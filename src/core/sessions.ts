/**
 * Chat sessions: each session wraps a pi Agent bound to one paper, persists its
 * transcript to SQLite and exposes snapshots to the UI.
 */
import { Agent, type AgentEvent, type ThinkingLevel } from "@earendil-works/pi-agent-core";
import { CliAgentEngine } from "./agents/engine";
import {
  extractEngineSnapshot,
  filterVisibleMessages,
  type AgentEngine,
} from "./agents/engine-types";
import {
  buildConclusionSystemPrompt,
  normalizeConclusionSource,
  parseConclusionResponse,
  shouldSkipAutoConclusion,
  type ConclusionSource,
} from "./conclusion";
import { getSettings } from "./config";
import { Emitter, globalEvents } from "./events";
import { clampThinking, completeText, getModel, isCliModel, streamFn } from "./llm";
import { getItem, paperKey, paperTitle, type PaperRef } from "./paper";
import { MemoryDistiller, readPromptMemory } from "./memory";
import { buildSystemPrompt } from "./prompts";
import * as store from "./store";
import { buildTools } from "./tools";
import { modelSupportsImages, visionModelId } from "./vision";
import type { ImageContent } from "@earendil-works/pi-ai";

export interface SessionSnapshot {
  meta: store.SessionMeta;
  conclusionSource: ConclusionSource | null;
  messages: any[];
  streaming: any | null;
  isStreaming: boolean;
  pendingTools: string[];
  /** Tools currently executing (for the live activity bar). */
  activeTools: ActiveTool[];
  /** When the current run started (ms), null when idle. */
  runStartedAt: number | null;
  /** Tool calls finished in the current run. */
  runToolCount: number;
  /** Number of streamed deltas received in the current run (diagnostics). */
  streamDeltas: number;
  modelId: string;
  thinkingLevel: string;
  version: number;
}

export interface ActiveTool {
  id: string;
  name: string;
  args: any;
  startedAt: number;
}

const DEFAULT_TITLE = "新会话";

function clone<T>(x: T): T {
  return x == null ? x : JSON.parse(JSON.stringify(x));
}

function userText(m: any): string {
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  return (m.content || [])
    .filter((c: any) => c.type === "text")
    .map((c: any) => c.text)
    .join("\n");
}

export type SessionContextGetter = () => { ref: PaperRef; attachmentID: number | null } | null;

export class SessionRuntime {
  readonly changes = new Emitter<SessionSnapshot>();
  agent: AgentEngine;
  private isCliEngine = false;
  private readonly ref: PaperRef;
  private readonly tools: ReturnType<typeof buildTools>;
  private unsubscribe: () => void = () => {};
  meta: store.SessionMeta;
  private conclusionSource: ConclusionSource | null = null;
  private persisted: number;
  private committed: any[] = [];
  private version = 0;
  private emitTimer: any = null;
  private persistChain: Promise<void> = Promise.resolve();
  private conclusionTimer: any = null;
  private readonly memory: MemoryDistiller;
  private turnModel = "";
  private turnQuestion = "";
  private flushOnEnd = false;
  private lastUser = "";
  private attachmentID: number | null = null;
  private disposed = false;
  private summary?: AbortController;
  private promptChanged = false;
  private activeTools = new Map<string, ActiveTool>();
  private runStartedAt: number | null = null;
  private runToolCount = 0;
  private streamDeltas = 0;

  constructor(
    meta: store.SessionMeta,
    messages: any[],
    conclusionSource: ConclusionSource | null = null,
    private readonly getContext: SessionContextGetter = () => Zotero.Gloss?.context.get() ?? null,
  ) {
    this.meta = meta;
    this.conclusionSource = conclusionSource;
    this.persisted = messages.length;
    const ref: PaperRef = { libraryID: meta.libraryID, itemKey: meta.itemKey };
    this.ref = ref;
    this.memory = new MemoryDistiller(ref, completeText);
    const settings = getSettings();
    const model = getModel(meta.model || settings.model);
    this.lastUser = userText([...messages].reverse().find((m) => m.role === "user"));
    this.tools = buildTools({
      paper: ref,
      currentAttachment: () => this.attachment(this.attachmentID),
      sessionId: meta.id,
      lastUserText: () => this.lastUser,
      currentModel: () => this.agent.state.model,
      notify: (ev) => {
        globalEvents.emit({
          sessionId: meta.id,
          libraryID: meta.libraryID,
          itemKey: meta.itemKey,
          ...ev,
        });
        if (ev.type === "session-updated") void this.reloadMeta();
      },
    });
    this.agent = this.createEngine(model, clampThinking(model, settings.thinkingLevel), messages);
    this.committed = clone(this.visibleMessages());
  }

  /** 按模型来源创建对应引擎：CLI Agent 或 pi Agent（DeepSeek API）。 */
  private createEngine(model: any, thinkingLevel: string, messages: any[]): AgentEngine {
    const systemPrompt = buildSystemPrompt(this.ref);
    const cli = isCliModel(model.id);
    const engine: AgentEngine = cli
      ? new CliAgentEngine(this.meta.id, this.ref, {
          systemPrompt,
          model,
          thinkingLevel,
          tools: this.tools,
          messages,
        })
      : (new Agent({
          initialState: {
            systemPrompt,
            model,
            thinkingLevel: thinkingLevel as ThinkingLevel,
            tools: this.tools,
            messages,
          },
          streamFn,
          sessionId: this.meta.id,
          toolExecution: "parallel",
        }) as unknown as AgentEngine);
    this.isCliEngine = cli;
    this.unsubscribe();
    this.unsubscribe = engine.subscribe((e: AgentEvent) => this.onEvent(e));
    return engine;
  }

  get isCli(): boolean {
    return this.isCliEngine;
  }

  /** 过滤系统消息（加载时会按当前配置重建）。 */
  private visibleMessages(): any[] {
    return filterVisibleMessages(this.agent.state.messages);
  }

  private onEvent(e: AgentEvent): void {
    if (e.type === "message_end") {
      const msg = e.message;
      if (msg.role === "user") {
        this.turnModel = this.agent.state.model.id;
        this.turnQuestion = this.lastUser = userText(msg);
      }
      if (msg.role === "assistant" && msg.stopReason === "stop" && this.turnQuestion) {
        this.memory.add(this.turnModel, this.turnQuestion, userText(msg));
        this.turnQuestion = "";
      }
    }
    switch (e.type) {
      case "agent_start":
        this.runStartedAt = Date.now();
        this.runToolCount = 0;
        this.streamDeltas = 0;
        break;
      case "message_update":
        this.streamDeltas++;
        break;
      case "tool_execution_start":
        this.activeTools.set(e.toolCallId, {
          id: e.toolCallId,
          name: e.toolName,
          args: clone(e.args),
          startedAt: Date.now(),
        });
        break;
      case "tool_execution_end":
        this.activeTools.delete(e.toolCallId);
        this.runToolCount++;
        break;
    }
    if (e.type === "agent_end") {
      if (this.flushOnEnd) {
        this.memory.flush();
        this.flushOnEnd = false;
      }
      this.turnQuestion = "";
      this.activeTools.clear();
      this.runStartedAt = null;
    }
    switch (e.type) {
      case "message_end":
      case "turn_end":
      case "agent_end":
        this.commit();
        this.persist();
        if (e.type === "agent_end") this.scheduleConclusion();
        break;
    }
    this.scheduleEmit();
  }

  private commit(): void {
    this.committed = clone(this.visibleMessages());
    this.version++;
  }

  private persist(): void {
    const all = this.visibleMessages();
    const from = Math.min(this.persisted, all.length);
    const snapshot = clone(all);
    this.persistChain = this.persistChain
      .then(async () => {
        await store.saveMessages(this.meta.id, snapshot, from);
        this.persisted = snapshot.length;
        this.meta.messageCount = snapshot.length;
        this.meta.updated = Date.now();
      })
      .catch((err) => Zotero.logError(err));
  }

  private scheduleEmit(): void {
    if (this.disposed || this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.changes.emit(this.snapshot());
    }, 40);
  }

  snapshot(): SessionSnapshot {
    const st = this.agent.state;
    const snap = extractEngineSnapshot(st);
    return {
      meta: { ...this.meta },
      conclusionSource: this.conclusionSource,
      messages: this.committed,
      streaming: snap.hasStreamingMessage ? clone(st.streamingMessage) : null,
      isStreaming: snap.isStreaming,
      pendingTools: snap.pendingTools,
      activeTools: [...this.activeTools.values()],
      runStartedAt: this.runStartedAt,
      runToolCount: this.runToolCount,
      streamDeltas: this.streamDeltas,
      modelId: snap.modelId,
      thinkingLevel: snap.thinkingLevel,
      version: this.version,
    };
  }

  get isStreaming(): boolean {
    return this.agent.state.isStreaming;
  }

  distillMemory(): void {
    this.memory.flush();
    this.flushOnEnd = this.isStreaming;
  }

  settingsChanged(): void {
    this.memory.cancel();
    this.turnQuestion = "";
    this.flushOnEnd = false;
    this.promptChanged = true;
    if (!getSettings().autoConclusion) {
      clearTimeout(this.conclusionTimer);
      this.summary?.abort();
    }
  }

  private attachment(id: number | null) {
    if (!id) return null;
    const att = Zotero.Items.get(id);
    if (
      !att ||
      att.deleted ||
      att.libraryID !== this.ref.libraryID ||
      (att.parentItem || att).key !== this.ref.itemKey
    ) {
      throw new Error("原附件不可用或与当前会话不匹配");
    }
    return att;
  }

  /** Send a user message (optionally with images). Returns its index in the visible transcript. */
  async send(
    text: string,
    images: ImageContent[] = [],
    attachmentID?: number | null,
  ): Promise<number> {
    if (this.disposed) throw new Error("会话已关闭");
    const content = text.trim();
    if (!content && !images.length) return -1;
    const memory = this.isStreaming || this.isCli ? "" : await readPromptMemory(this.ref);
    if (this.disposed) throw new Error("会话已关闭");
    // 每轮锁定附件，切换标签页不会改变正在执行的工具目标。
    const ctx = this.getContext();
    const target =
      attachmentID === undefined
        ? ctx && paperKey(ctx.ref) === paperKey(this.ref)
          ? ctx.attachmentID
          : null
        : attachmentID;
    if (this.isStreaming && this.attachmentID !== target)
      throw new Error("其他附件正在回答，请稍后发送或新建会话");
    this.attachment(target);
    this.attachmentID = target;
    if (this.promptChanged && !this.isStreaming) {
      const { model, thinkingLevel } = this.agent.state;
      this.agent = this.createEngine(model, thinkingLevel, this.visibleMessages());
      this.promptChanged = false;
    }
    clearTimeout(this.conclusionTimer);
    this.summary?.abort();
    // CLI agents take images themselves (inline or as workspace files)
    if (images.length && !this.isCli && !modelSupportsImages(this.agent.state.model)) {
      // e.g. DeepSeek V4 Pro is text-only: switch this session to a vision model.
      const vision = visionModelId(getSettings().quickModel);
      if (!vision) throw new Error("当前没有支持图片的模型（需要 DeepSeek V4.1 Flash）");
      this.setModel(vision);
      globalEvents.emit({
        type: "model-switched",
        sessionId: this.meta.id,
        libraryID: this.meta.libraryID,
        itemKey: this.meta.itemKey,
        model: vision,
      });
    }
    if (this.isStreaming) {
      this.agent.followUp({
        role: "user",
        content: images.length ? [{ type: "text", text: content }, ...images] : content,
        timestamp: Date.now(),
      });
      return this.committed.length;
    }
    const index = this.visibleMessages().length;
    this.agent.state.systemPrompt = buildSystemPrompt(this.ref) + memory;
    this.lastUser = content;
    if (!this.meta.title || this.meta.title === DEFAULT_TITLE) {
      const cleaned = content
        .split(/\r?\n/)
        .filter((line) => !/^\s*>/.test(line) && !/^\s*[（(](?:第\s*.+\s*页|图片来自)/.test(line))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      this.meta.title = (cleaned || content.replace(/\s+/g, " ").trim()).slice(0, 30);
      void store
        .updateSession(this.meta.id, { title: this.meta.title })
        .catch((err) => Zotero.logError(err));
      globalEvents.emit({
        type: "sessions-changed",
        libraryID: this.meta.libraryID,
        itemKey: this.meta.itemKey,
      });
    }
    const run = images.length
      ? this.agent.prompt(content || "请看这张图。", images)
      : this.agent.prompt(content);
    this.scheduleEmit();
    run.catch((err) => {
      Zotero.logError(err);
      this.scheduleEmit();
    });
    return index;
  }

  abort(): void {
    this.agent.abort();
  }

  /** Retry after an error / abort: drop the failed assistant message and continue. */
  async retry(): Promise<void> {
    if (this.disposed || this.isStreaming) return;
    const memory = this.isCli ? "" : await readPromptMemory(this.ref);
    if (this.disposed || this.isStreaming) return;
    this.agent.state.systemPrompt = buildSystemPrompt(this.ref) + memory;
    const msgs = this.agent.state.messages;
    this.turnModel = this.agent.state.model.id;
    this.turnQuestion = this.lastUser = userText(
      [...msgs].reverse().find((m) => m.role === "user"),
    );
    const last = msgs[msgs.length - 1] as any;
    if (
      last?.role === "assistant" &&
      (last.stopReason === "error" || last.stopReason === "aborted")
    ) {
      this.agent.state.messages = msgs.slice(0, -1);
      this.persisted = Math.min(this.persisted, this.visibleMessages().length);
    }
    this.commit();
    this.scheduleEmit();
    await this.agent.continue().catch((err) => Zotero.logError(err));
  }

  setModel(modelId: string, thinkingLevel?: string): void {
    const model = getModel(modelId);
    if (isCliModel(modelId) !== this.isCli) {
      // Switching between the API and a CLI agent: rebuild the engine on the same transcript.
      if (this.isStreaming) throw new Error("请等当前回答结束后再切换模型来源");
      const level = clampThinking(model, thinkingLevel || this.agent.state.thinkingLevel);
      const messages = this.visibleMessages();
      this.agent.abort();
      this.agent = this.createEngine(model, level, messages);
      this.meta.model = modelId;
      void store
        .updateSession(this.meta.id, { model: modelId })
        .catch((err) => Zotero.logError(err));
      this.scheduleEmit();
      return;
    }
    this.agent.state.model = model;
    this.agent.state.thinkingLevel = clampThinking(
      model,
      thinkingLevel || this.agent.state.thinkingLevel,
    ) as ThinkingLevel;
    this.meta.model = modelId;
    void store.updateSession(this.meta.id, { model: modelId }).catch((err) => Zotero.logError(err));
    this.scheduleEmit();
  }

  setThinking(level: string): void {
    this.agent.state.thinkingLevel = clampThinking(this.agent.state.model, level) as ThinkingLevel;
    this.scheduleEmit();
  }

  async reloadMeta(): Promise<void> {
    const [m, src] = await Promise.all([
      store.getSession(this.meta.id),
      store.getConclusionSource(this.meta.id),
    ]);
    if (m) this.meta = m;
    this.conclusionSource = normalizeConclusionSource(src);
    this.scheduleEmit();
  }

  /** 手动重新生成会话结论（允许覆盖 agent 记录的结论）。 */
  async regenerateConclusion(): Promise<void> {
    clearTimeout(this.conclusionTimer);
    this.summary?.abort();
    await this.generateConclusion(true);
  }

  /** 更新会话结论正文及来源标记，持久化并通知界面刷新。 */
  async setConclusion(conclusion: string, source: ConclusionSource | null = null): Promise<void> {
    const text = conclusion.trim();
    const nextSource = text ? normalizeConclusionSource(source) : null;
    clearTimeout(this.conclusionTimer);
    this.summary?.abort();
    await store.saveSessionConclusion(this.meta.id, text, nextSource);
    this.meta.conclusion = text;
    this.conclusionSource = nextSource;
    this.scheduleEmit();
    globalEvents.emit({
      type: "sessions-changed",
      libraryID: this.meta.libraryID,
      itemKey: this.meta.itemKey,
    });
  }

  /** 清空会话结论并移除来源标记。 */
  async clearConclusion(): Promise<void> {
    await this.setConclusion("", null);
  }

  private scheduleConclusion(): void {
    if (!getSettings().autoConclusion) return;
    clearTimeout(this.conclusionTimer);
    this.conclusionTimer = setTimeout(() => void this.generateConclusion(), 2500);
  }

  private async generateConclusion(force = false): Promise<void> {
    if (this.disposed || this.isStreaming) return;
    const settings = getSettings();
    if (!force && !settings.autoConclusion) return;
    const existingSource = normalizeConclusionSource(await store.getConclusionSource(this.meta.id));
    this.conclusionSource = existingSource;
    if (shouldSkipAutoConclusion(existingSource, !!this.meta.conclusion?.trim(), force)) return;
    const msgs = this.visibleMessages().filter(
      (m: any) => m.role === "user" || m.role === "assistant",
    );
    const transcript = msgs
      .map((m: any) => `${m.role === "user" ? "User" : "Assistant"}: ${userText(m)}`)
      .filter((s) => s.length > 12)
      .join("\n\n");
    if (transcript.length < 40) return;
    const ctrl = new AbortController();
    this.summary = ctrl;
    try {
      const out = await completeText(
        {
          systemPrompt: buildConclusionSystemPrompt(settings.replyLanguage),
          messages: [
            {
              role: "user",
              content: `Paper: ${this.meta.paperTitle}\nExisting conclusion: ${this.meta.conclusion || "(none)"}\n\nConversation:\n${transcript.slice(-14000)}`,
              timestamp: Date.now(),
            },
          ],
        },
        { signal: ctrl.signal },
      );
      if (ctrl.signal.aborted) return;
      const parsed = parseConclusionResponse(out);
      const patch: Partial<Pick<store.SessionMeta, "title" | "conclusion">> = {};
      // 防止异步生成期间并发写入新结论，复核持久化后的来源与结论正文
      const [rawLatestSource, latestMeta] = await Promise.all([
        store.getConclusionSource(this.meta.id),
        store.getSession(this.meta.id),
      ]);
      const latestSource = normalizeConclusionSource(rawLatestSource);
      const hasLatestConclusion = !!(
        latestMeta ? latestMeta.conclusion : this.meta.conclusion
      )?.trim();
      const skipConclusion = shouldSkipAutoConclusion(latestSource, hasLatestConclusion, force);
      if (ctrl.signal.aborted) return;
      if (!skipConclusion && parsed.conclusion) patch.conclusion = parsed.conclusion;
      const locked = await store.isTitleLocked(this.meta.id);
      if (ctrl.signal.aborted) return;
      if (!locked && parsed.title) patch.title = parsed.title;
      if (Object.keys(patch).length) {
        await store.applyAutoConclusion(this.meta.id, patch);
        if (patch.conclusion) this.conclusionSource = "auto";
        Object.assign(this.meta, patch);
        this.scheduleEmit();
        globalEvents.emit({
          type: "sessions-changed",
          libraryID: this.meta.libraryID,
          itemKey: this.meta.itemKey,
        });
      } else if (skipConclusion) {
        this.conclusionSource = latestSource;
      }
    } catch (e) {
      Zotero.debug(`[Gloss] conclusion generation failed: ${e}`);
      if (force) throw e;
    } finally {
      if (this.summary === ctrl) delete this.summary;
    }
  }

  dispose(): Promise<void> {
    this.memory.cancel();
    this.disposed = true;
    this.summary?.abort();
    clearTimeout(this.conclusionTimer);
    clearTimeout(this.emitTimer);
    this.unsubscribe();
    this.agent.abort();
    this.changes.clear();
    return this.persistChain;
  }
}

export class SessionManager {
  private runtimes = new Map<string, SessionRuntime>();
  private pending = new Map<string, Promise<string | null>>();

  constructor(private readonly getContext?: SessionContextGetter) {}

  async list(ref: PaperRef): Promise<store.SessionMeta[]> {
    return store.listSessionsForPaper(ref.libraryID, ref.itemKey);
  }

  paperChanged(ref: PaperRef | null): void {
    for (const rt of this.runtimes.values())
      if (!ref || paperKey(rt.meta) !== paperKey(ref)) rt.distillMemory();
  }

  async create(ref: PaperRef, opts?: { activate?: boolean }): Promise<store.SessionMeta> {
    if (opts?.activate !== false) {
      for (const rt of this.runtimes.values())
        if (paperKey(rt.meta) === paperKey(ref)) rt.distillMemory();
      const existing = await this.list(ref);
      const empty = existing.find(
        (s) => s.messageCount === 0 && !this.runtimes.get(s.id)?.agent.state.isStreaming,
      );
      if (empty) {
        await this.setActive(ref, empty.id);
        return empty;
      }
    }
    const item = getItem(ref);
    const meta = await store.createSession({
      id: store.newSessionID(),
      libraryID: ref.libraryID,
      itemKey: ref.itemKey,
      paperTitle: item ? paperTitle(item) : "",
      title: DEFAULT_TITLE,
      conclusion: "",
      model: getSettings().model,
    });
    if (opts?.activate !== false) await this.setActive(ref, meta.id);
    globalEvents.emit({ type: "sessions-changed", libraryID: ref.libraryID, itemKey: ref.itemKey });
    return meta;
  }

  /** Active session for a paper: last used, else most recent, else a new one. */
  async activeSessionId(ref: PaperRef, createIfMissing = true): Promise<string | null> {
    if (!createIfMissing) return this.findActive(ref);
    const key = paperKey(ref);
    const existing = this.pending.get(key);
    if (existing) return existing;
    const request = this.findActive(ref).then(async (id) => id ?? (await this.create(ref)).id);
    this.pending.set(key, request);
    try {
      return await request;
    } finally {
      this.pending.delete(key);
    }
  }

  private async findActive(ref: PaperRef): Promise<string | null> {
    const saved = await store.getActiveSessionId(paperKey(ref));
    const meta = saved && (await store.getSession(saved));
    if (meta && paperKey(meta) === paperKey(ref)) return meta.id;
    const list = await this.list(ref);
    return list[0]?.id ?? null;
  }

  async setActive(ref: PaperRef, id: string): Promise<void> {
    await store.setActiveSessionId(paperKey(ref), id);
  }

  async open(id: string): Promise<SessionRuntime> {
    let rt = this.runtimes.get(id);
    if (rt) return rt;
    const meta = await store.getSession(id);
    if (!meta) throw new Error(`Session ${id} not found`);
    const [messages, rawSource] = await Promise.all([
      store.loadMessages(id),
      store.getConclusionSource(id),
    ]);
    rt = this.runtimes.get(id); // re-check after awaits
    if (rt) return rt;
    rt = new SessionRuntime(meta, messages, normalizeConclusionSource(rawSource), this.getContext);
    this.runtimes.set(id, rt);
    return rt;
  }

  async rename(id: string, title: string): Promise<void> {
    await store.renameSession(id, title);
    const rt = this.runtimes.get(id);
    if (rt) await rt.reloadMeta();
    const meta = rt?.meta ?? (await store.getSession(id));
    if (meta)
      globalEvents.emit({
        type: "sessions-changed",
        libraryID: meta.libraryID,
        itemKey: meta.itemKey,
      });
  }

  async remove(id: string): Promise<void> {
    const meta = await store.getSession(id);
    await this.runtimes.get(id)?.dispose();
    this.runtimes.delete(id);
    if (!meta) return;
    await store.deleteSession(id, paperKey(meta));
    globalEvents.emit({
      type: "sessions-changed",
      libraryID: meta.libraryID,
      itemKey: meta.itemKey,
    });
  }

  /** 设置变更在下一轮生效，不打断进行中的请求。 */
  refreshAll(): void {
    for (const rt of this.runtimes.values()) rt.settingsChanged();
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.runtimes.values()].map((rt) => rt.dispose()));
    this.runtimes.clear();
  }
}
