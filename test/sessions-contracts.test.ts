import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

interface FakeSessionMeta {
  id: string;
  libraryID: number;
  itemKey: string;
  paperTitle: string;
  title: string;
  conclusion: string;
  model: string;
  created: number;
  updated: number;
  messageCount: number;
}

/** 构造内存版 store/Agent/LLM 测试桩，暴露外部状态观测口。 */
function createSessionHarness() {
  const sessions = new Map<string, FakeSessionMeta>();
  const activeByPaper = new Map<string, string>();
  const conclusionSources = new Map<string, string>();
  const titleLocks = new Set<string>();
  const messagesBySession = new Map<string, any[]>();
  const savedConclusions: Array<{ id: string; text: string; source: string | null }> = [];
  const appliedAuto: Array<{
    id: string;
    patch: Partial<Pick<FakeSessionMeta, "title" | "conclusion">>;
  }> = [];
  const agentListeners = new Set<(e: any) => void>();
  let seq = 0;

  let settings = {
    model: "m",
    quickModel: "m",
    thinkingLevel: "low",
    autoConclusion: true,
    replyLanguage: "简体中文",
  };
  let completeTextImpl: (input: any, opts?: { signal?: AbortSignal }) => Promise<string> =
    async () => JSON.stringify({ title: "自动标题", conclusion: "自动结论" });

  const state = {
    sessions,
    activeByPaper,
    conclusionSources,
    titleLocks,
    messagesBySession,
    savedConclusions,
    appliedAuto,
    getSettings: () => settings,
    setSettings: (next: Partial<typeof settings>) => {
      settings = { ...settings, ...next };
    },
    setCompleteText: (fn: typeof completeTextImpl) => {
      completeTextImpl = fn;
    },
    emitAgentEvent: (ev: any) => {
      for (const fn of [...agentListeners]) fn(ev);
    },
    registerAgentListener: (fn: (e: any) => void) => {
      agentListeners.add(fn);
      return () => {
        agentListeners.delete(fn);
      };
    },
    newId: () => `s${++seq}`,
    runCompleteText: (input: any, opts?: { signal?: AbortSignal }) => completeTextImpl(input, opts),
  };

  (globalThis as any).__glossSessionHarness = state;

  const stubs = new Map<string, string>([
    [
      "@earendil-works/pi-agent-core",
      `
      export class Agent {
        constructor(opts) {
          this.state = {
            tools: opts.initialState.tools,
            model: opts.initialState.model,
            thinkingLevel: opts.initialState.thinkingLevel,
            messages: opts.initialState.messages || [],
            isStreaming: false,
          };
        }
        subscribe(fn) { return globalThis.__glossSessionHarness.registerAgentListener(fn); }
        abort() { this.state.isStreaming = false; }
        async prompt() {}
        followUp() {}
        async continue() {}
      }
      `,
    ],
    [
      "./engine",
      `export class CliAgentEngine { constructor() { this.state = { model: { id: "m" }, thinkingLevel: "low", messages: [], isStreaming: false }; } subscribe() { return () => {}; } abort() {} async prompt() {} followUp() {} async continue() {} }`,
    ],
    [
      "./agents/engine-types",
      `
      export const extractEngineSnapshot = (st) => ({
        modelId: st.model?.id || "m",
        thinkingLevel: st.thinkingLevel || "low",
        isStreaming: !!st.isStreaming,
        hasStreamingMessage: false,
        pendingTools: [],
      });
      export const filterVisibleMessages = (m) => m;
      `,
    ],
    [
      "./config",
      `export const getSettings = () => globalThis.__glossSessionHarness.getSettings();`,
    ],
    [
      "./llm",
      `
      export const clampThinking = (_, l) => l;
      export const completeText = (input, opts) => globalThis.__glossSessionHarness.runCompleteText(input, opts);
      export const getModel = (id) => ({ id });
      `,
    ],
    [
      "../llm",
      `
      export const clampThinking = (_, l) => l;
      export const isCliModel = () => false;
      export const streamFn = async () => {};
      `,
    ],
    [
      "./paper",
      `
      export const getItem = (r) => ({ key: r.itemKey, libraryID: r.libraryID });
      export const paperKey = (r) => r.libraryID + ":" + r.itemKey;
      export const paperTitle = (it) => "Paper " + it.key;
      `,
    ],
    ["./prompts", `export const buildSystemPrompt = () => "";`],
    ["./tools", `export const buildTools = () => []; export const localTools = () => [];`],
    ["./vision", `export const visionModelId = () => "v";`],
    ["../vision", `export const modelSupportsImages = () => true;`],
    [
      "./store",
      `
      const h = () => globalThis.__glossSessionHarness;
      export const newSessionID = () => h().newId();
      export const createSession = async (data) => {
        const now = Date.now();
        const meta = { ...data, created: now, updated: now, messageCount: 0 };
        h().sessions.set(meta.id, meta);
        return { ...meta };
      };
      export const getSession = async (id) => {
        const m = h().sessions.get(id);
        return m ? { ...m } : null;
      };
      export const listSessionsForPaper = async (libraryID, itemKey) =>
        [...h().sessions.values()]
          .filter((s) => s.libraryID === libraryID && s.itemKey === itemKey)
          .sort((a, b) => b.updated - a.updated)
          .map((s) => ({ ...s }));
      export const getActiveSessionId = async (key) => h().activeByPaper.get(key) ?? null;
      export const setActiveSessionId = async (key, id) => { h().activeByPaper.set(key, id); };
      export const loadMessages = async (id) => h().messagesBySession.get(id) ?? [];
      export const saveMessages = async (id, msgs) => {
        h().messagesBySession.set(id, msgs);
        const m = h().sessions.get(id);
        if (m) { m.messageCount = msgs.length; m.updated = Date.now(); }
      };
      export const updateSession = async (id, patch) => {
        const m = h().sessions.get(id);
        if (m) Object.assign(m, patch);
      };
      export const renameSession = async (id, title) => {
        const m = h().sessions.get(id);
        if (m) { m.title = title; h().titleLocks.add(id); }
      };
      export const deleteSession = async (id, pKey) => {
        h().sessions.delete(id);
        h().messagesBySession.delete(id);
        h().conclusionSources.delete(id);
        if (h().activeByPaper.get(pKey) === id) h().activeByPaper.delete(pKey);
      };
      export const getConclusionSource = async (id) => h().conclusionSources.get(id) ?? null;
      export const isTitleLocked = async (id) => h().titleLocks.has(id);
      export const saveSessionConclusion = async (id, text, source) => {
        h().savedConclusions.push({ id, text, source });
        const m = h().sessions.get(id);
        if (m) m.conclusion = text;
        if (source) h().conclusionSources.set(id, source);
        else h().conclusionSources.delete(id);
      };
      export const applyAutoConclusion = async (id, patch) => {
        h().appliedAuto.push({ id, patch });
        const m = h().sessions.get(id);
        if (m) Object.assign(m, patch);
        if (patch.title) h().titleLocks.add(id);
        if (patch.conclusion) h().conclusionSources.set(id, "auto");
      };
      `,
    ],
  ]);

  const prevZotero = (globalThis as any).Zotero;
  (globalThis as any).Zotero = {
    Items: { get: () => null },
    logError: () => {},
    debug: () => {},
  };

  const cleanup = () => {
    delete (globalThis as any).__glossSessionHarness;
    (globalThis as any).Zotero = prevZotero;
  };

  return { state, stubs, cleanup };
}

function makeTranscript(): any[] {
  return [
    {
      role: "user",
      content: "请解释这篇论文的核心贡献和实验设计方法，以及它在长文档场景下的局限。",
    },
    {
      role: "assistant",
      content: "论文提出了基于结构化脉络的阅读辅助机制，并在双页样例与真实文献上验证了锚定准确率。",
    },
  ];
}

describe("SessionManager / SessionRuntime 外部契约", () => {
  it("多会话切换保持活跃指针、列表与跨论文隔离一致", async () => {
    const h = createSessionHarness();
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const p1 = { libraryID: 1, itemKey: "PAPER1" };
      const p2 = { libraryID: 1, itemKey: "PAPER2" };

      // 并发请求同一篇论文的活跃会话只创建一个实例
      const [firstA, firstB] = await Promise.all([
        mgr.activeSessionId(p1),
        mgr.activeSessionId(p1),
      ]);
      assert.equal(firstA, firstB);
      assert.equal((await mgr.list(p1)).length, 1);

      // 默认再次创建会复用已有空会话，不会产生重复空会话
      const s1 = await mgr.create(p1, { activate: true });
      assert.equal(s1.id, firstA);
      const s2 = await mgr.create(p1, { activate: false });
      assert.equal(await mgr.activeSessionId(p1, false), s1.id);

      await mgr.setActive(p1, s2.id);
      assert.equal(await mgr.activeSessionId(p1, false), s2.id);

      const other = await mgr.create(p2);
      assert.equal(await mgr.activeSessionId(p2, false), other.id);
      assert.equal(await mgr.activeSessionId(p1, false), s2.id);

      // 删除当前活跃会话后回退到剩余会话
      await mgr.remove(s2.id);
      const fallback = await mgr.activeSessionId(p1, false);
      assert.equal(fallback, s1.id);
      assert.equal((await mgr.list(p1)).length, 1);

      await mgr.dispose();
    } finally {
      h.cleanup();
    }
  });

  it("自动结论异步竞态：旧请求晚返回不得覆盖新写入的 agent 结论", async () => {
    const h = createSessionHarness();
    let resolveStale!: (v: string) => void;
    let calls = 0;
    h.state.setCompleteText(
      () =>
        new Promise<string>((resolve) => {
          calls++;
          resolveStale = resolve;
        }),
    );

    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const p = { libraryID: 1, itemKey: "RACE1" };
      const meta = await mgr.create(p);
      h.state.messagesBySession.set(meta.id, makeTranscript());

      await mgr.open(meta.id);
      // 通过真实自动触发路径（agent_end -> 2500ms 防抖）启动 force=false 的自动结论生成
      h.state.emitAgentEvent({ type: "agent_end" });
      mock.timers.tick(2600);

      // 等待异步 store 读取完成并发起 completeText
      for (let i = 0; i < 10 && calls === 0; i++) {
        await new Promise((r) => setImmediate(r));
      }
      assert.equal(calls, 1);

      // 在旧请求返回前，外部并发写入新结论与来源标记
      const stored = h.state.sessions.get(meta.id);
      assert.ok(stored);
      stored.conclusion = "Agent 最新结论";
      h.state.conclusionSources.set(meta.id, "agent");

      // 旧请求此时才返回
      resolveStale(JSON.stringify({ title: "旧自动标题", conclusion: "旧自动结论" }));
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setImmediate(r));
      }

      // 结论仍保持 agent 写入的内容，来源标记未被改写为 auto（仅允许更新尚未锁定的标题）
      assert.equal(h.state.sessions.get(meta.id)?.conclusion, "Agent 最新结论");
      assert.equal(h.state.conclusionSources.get(meta.id), "agent");
      assert.equal(
        h.state.appliedAuto.every((entry) => !("conclusion" in entry.patch)),
        true,
      );

      await mgr.dispose();
    } finally {
      mock.timers.reset();
      h.cleanup();
    }
  });

  it("清空结论会重置来源标记、中止在途请求并允许重新自动生成", async () => {
    const h = createSessionHarness();
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const p = { libraryID: 1, itemKey: "CLR1" };
      const meta = await mgr.create(p);
      const stored = h.state.sessions.get(meta.id);
      assert.ok(stored);
      stored.conclusion = "已有结论";
      h.state.conclusionSources.set(meta.id, "agent");
      h.state.messagesBySession.set(meta.id, makeTranscript());

      const rt = await mgr.open(meta.id);
      assert.equal(rt.snapshot().conclusionSource, "agent");

      await rt.clearConclusion();
      assert.equal(rt.snapshot().meta.conclusion, "");
      assert.equal(rt.snapshot().conclusionSource, null);
      assert.equal(h.state.conclusionSources.has(meta.id), false);
      assert.deepEqual(h.state.savedConclusions.at(-1), { id: meta.id, text: "", source: null });

      // 清空后再次执行 regenerateConclusion 可以写入新结论并标记来源为 auto
      h.state.setCompleteText(async () => JSON.stringify({ conclusion: "重新生成的结论" }));
      await rt.regenerateConclusion();
      assert.equal(rt.snapshot().meta.conclusion, "重新生成的结论");
      assert.equal(rt.snapshot().conclusionSource, "auto");

      await mgr.dispose();
    } finally {
      h.cleanup();
    }
  });

  it("dispose 清理待触发的 emit/结论定时器、中止在途请求并拒绝后续 send", async () => {
    const h = createSessionHarness();
    let completeCalls = 0;
    h.state.setCompleteText(async () => {
      completeCalls++;
      return JSON.stringify({ conclusion: "不应生成" });
    });

    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const p = { libraryID: 1, itemKey: "DISP1" };
      const meta = await mgr.create(p);
      h.state.messagesBySession.set(meta.id, makeTranscript());

      const rt = await mgr.open(meta.id);
      let emitted = 0;
      rt.changes.on(() => {
        emitted++;
      });

      // 触发 agent_end：会调度 40ms emit 定时器与 2500ms 结论定时器
      h.state.emitAgentEvent({ type: "agent_end" });
      await rt.dispose();

      // 推进时间超过两个定时器周期，都不应再触发
      mock.timers.tick(5000);
      await Promise.resolve();
      assert.equal(emitted, 0);
      assert.equal(completeCalls, 0);

      await assert.rejects(() => rt.send("已关闭会话消息"), /已关闭/);
    } finally {
      mock.timers.reset();
      h.cleanup();
    }
  });
});
it("新建会话仅用当前记忆和新增的完整文本轮次沉淀", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = createSessionHarness();
  try {
    Object.assign((globalThis as any).Zotero, {
      Libraries: { userLibraryID: 1 },
      File: { pathToFile: () => ({ exists: () => false }) },
      DataDirectory: { dir: "data" },
    });
    Object.assign(globalThis, {
      PathUtils: { join: (...parts: string[]) => parts.join("/") },
      IOUtils: { exists: async () => true, readUTF8: async () => "已有记忆" },
    });
    const { SessionManager } = await bundleAndImport("src/core/sessions.ts", h.stubs);
    const manager = new SessionManager(() => null);
    const ref = { libraryID: 1, itemKey: "ABCDEFGH" };
    const { id } = await manager.create(ref);
    h.state.messagesBySession.set(id, makeTranscript());
    const runtime = await manager.open(id);
    h.state.setSettings({ autoConclusion: false });
    const sent: string[] = [];
    h.state.setCompleteText(async (input) => {
      sent.push(input.messages[0].content);
      return "[]";
    });
    await runtime.send("新增问题");
    for (const message of [
      { role: "user", content: "新增问题" },
      { role: "toolResult", content: "工具正文" },
      {
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "thinking", thinking: "秘密" },
          { type: "text", text: "新增答案" },
        ],
      },
    ]) {
      runtime.agent.state.messages.push(message);
      h.state.emitAgentEvent({ type: "message_end", message });
    }
    h.state.emitAgentEvent({ type: "agent_end" });
    t.mock.timers.tick(3000);
    assert.equal(sent.length, 0);
    await manager.create(ref);
    t.mock.timers.tick(3000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.match(sent[0] ?? "", /已有记忆/);
    assert.match(sent[0] ?? "", /新增答案/);
    assert.doesNotMatch(sent[0] ?? "", /核心贡献|秘密|工具正文/);
    await manager.dispose();
  } finally {
    h.cleanup();
    Reflect.deleteProperty(globalThis, "PathUtils");
    Reflect.deleteProperty(globalThis, "IOUtils");
  }
});
