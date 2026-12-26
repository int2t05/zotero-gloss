/**
 * CliAgentEngine: drives a chat session with a CLI agent (Claude Code, Codex,
 * Antigravity) behind the same surface SessionRuntime uses on pi's Agent —
 * `state`, `subscribe()` with pi-style events, `prompt()`, `followUp()`,
 * `continue()`, `abort()` — and produces pi-format messages, so the chat UI,
 * persistence and session titling work unchanged.
 *
 * Tool calls are reported by the MCP bridge (which executes them), so the
 * transcript shows the same tool cards whichever CLI is used. The CLI keeps
 * its own conversation (resumed by id); when a session switches source, the
 * part of the transcript the CLI hasn't seen is passed along as context.
 */
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { getSettings } from "../../platform/config";
import type { BridgeRun } from "../mcp/bridge";
import { readPromptMemory } from "../../memory/memory";
import type { PaperRef } from "../../pdf/paper";
import { buildCliSystemPrompt } from "../../prompts";
import type { Tool } from "../../integrations/common";
import { CliEventTranslator } from "./event-translator";
import {
  CLI_PROVIDERS,
  mapEffort,
  parseAgyCatalogJson,
  parseCliModelId,
  type CliTurnSpec,
} from "./providers";
import { runCliTurn } from "./runner";
import { ensurePaperWorkspace, getCliState, saveAttachment, setCliState } from "./workspace";
import type { AgentEngine, AgentEngineState } from "./engine-types";

type Listener = (e: AgentEvent) => void;

function errorMessage(err: unknown): string {
  if (err !== null && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}

function userText(m: AgentMessage | undefined): string {
  if (m?.role !== "user") return "";
  if (typeof m.content === "string") return m.content;
  return m.content
    .filter((c): c is TextContent => c.type === "text")
    .map((c) => c.text)
    .join("\n");
}

function userImages(m: AgentMessage | undefined): ImageContent[] {
  if (m?.role !== "user" || typeof m.content === "string") return [];
  return m.content.filter((c): c is ImageContent => c.type === "image");
}

/** Compact text transcript for handing earlier turns to a CLI session that hasn't seen them. */
function transcriptForContext(messages: AgentMessage[], maxChars = 16000): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      const t = userText(m).trim();
      if (t) lines.push(`User: ${t}`);
    } else if (m.role === "assistant") {
      const parts: string[] = [];
      for (const c of m.content) {
        if (c.type === "text" && c.text.trim()) parts.push(c.text.trim());
        else if (c.type === "toolCall")
          parts.push(`[called ${c.name}(${JSON.stringify(c.arguments || {}).slice(0, 160)})]`);
      }
      if (parts.length) lines.push(`Assistant: ${parts.join("\n")}`);
    }
  }
  let text = lines.join("\n\n");
  if (text.length > maxChars) text = "…" + text.slice(-maxChars);
  return text;
}

export class CliAgentEngine implements AgentEngine {
  readonly state: AgentEngineState & { pendingToolCalls: Set<string> };
  private listeners = new Set<Listener>();
  private queue: AgentMessage[] = [];
  private ctrl: AbortController | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly sessionId: string,
    private readonly paper: PaperRef,
    init: {
      systemPrompt: string;
      model: AgentEngineState["model"];
      thinkingLevel: string;
      tools: Tool[];
      messages: AgentMessage[];
    },
  ) {
    this.state = {
      ...init,
      isStreaming: false,
      streamingMessage: null,
      pendingToolCalls: new Set(),
    };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: AgentEvent): void {
    for (const fn of [...this.listeners]) {
      try {
        fn(e);
      } catch (err) {
        Zotero.logError(err);
      }
    }
  }

  async prompt(text: string, images: ImageContent[] = []): Promise<void> {
    const msg: AgentMessage = {
      role: "user",
      content: images.length ? [{ type: "text", text }, ...images] : text,
      timestamp: Date.now(),
    };
    if (this.state.isStreaming) {
      this.queue.push(msg);
      return;
    }
    await this.start(msg, true);
  }

  followUp(msg: AgentMessage): void {
    if (this.state.isStreaming) this.queue.push(msg);
    else void this.start(msg, true);
  }

  /** Re-run the last user message (after a failed / aborted reply was dropped). */
  async continue(): Promise<void> {
    if (this.state.isStreaming) return;
    const last = [...this.state.messages].reverse().find((m) => m.role === "user");
    if (!last) return;
    await this.start(last, false);
  }

  abort(): void {
    this.queue = [];
    this.ctrl?.abort();
  }

  private async start(userMsg: AgentMessage, append: boolean): Promise<void> {
    this.running = this.turn(userMsg, append);
    await this.running;
    this.running = null;
    const next = this.queue.shift();
    if (next) await this.start(next, true);
  }

  private async turn(userMsg: AgentMessage, append: boolean): Promise<void> {
    const st = this.state;
    const parsed = parseCliModelId(st.model.id);
    if (!parsed) throw new Error(`不是 CLI 模型：${st.model.id}`);
    const { provider, model } = parsed;
    const settings = getSettings();
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    st.isStreaming = true;

    const translator = new CliEventTranslator({
      provider,
      modelId: st.model.id,
      pendingToolCalls: st.pendingToolCalls,
    });
    const dispatch = (events: AgentEvent[]) => {
      for (const e of events) {
        if (e.type === "message_end") {
          st.messages = [...st.messages, e.message];
        } else if (e.type === "message_start" && e.message.role === "assistant") {
          st.streamingMessage = e.message;
        } else if (e.type === "agent_end") {
          st.streamingMessage = null;
          st.isStreaming = false;
          this.emit({ type: "agent_end", messages: st.messages });
          continue;
        }
        this.emit(e);
      }
    };

    dispatch(translator.start(append ? userMsg : undefined));
    const userIndex = st.messages.lastIndexOf(userMsg);

    const bridge: BridgeRun = {
      tools: st.tools,
      signal: ctrl.signal,
      onToolStart: (call) => dispatch(translator.toolStart(call)),
      onToolEnd: (call, r, isError) =>
        dispatch(translator.toolEnd(call, r.content || [], r.details ?? {}, isError)),
    };

    let error: string | undefined;
    let aborted = false;
    let resumedFrom: string | undefined;
    let nativeId: string | undefined;
    try {
      const cliSystemPrompt = buildCliSystemPrompt(st.systemPrompt);
      const dir = await ensurePaperWorkspace(this.paper, cliSystemPrompt);
      const saved = await getCliState(this.sessionId);
      const resume = saved && saved.provider === provider ? saved : null;
      resumedFrom = resume?.nativeId;
      // Earlier turns the CLI session hasn't seen (new session, or turns answered by another source)
      const unseen = st.messages.slice(resume ? Math.min(resume.synced, userIndex) : 0, userIndex);
      const context = transcriptForContext(unseen);
      let prompt = userText(userMsg).trim() || "请看这张图。";
      if (context)
        prompt = `<conversation_so_far>\n${context}\n</conversation_so_far>\n\n${prompt}`;
      const images = userImages(userMsg);
      const effort = mapEffort(
        provider,
        st.thinkingLevel,
        model,
        parseAgyCatalogJson(settings.cliAgyCatalog),
      );
      const def = CLI_PROVIDERS[provider];
      // 仅使用原生追加系统指令的途径，避免覆盖已有指令、污染用户消息或写入工作区。
      const memory = provider === "claude-code" ? await readPromptMemory(this.paper) : "";
      const newSessionId = def.supportsNewSessionId && !resume ? crypto.randomUUID() : undefined;
      const spec: CliTurnSpec = {
        prompt,
        systemPrompt: cliSystemPrompt + memory,
        instructionsInWorkspace: def.instructionsInWorkspace,
        model,
        ...(effort !== undefined ? { effort } : {}),
        ...(resume?.nativeId !== undefined ? { resumeId: resume.nativeId } : {}),
        ...(newSessionId !== undefined ? { newSessionId } : {}),
        isolate: settings.cliIsolateConfig,
        ...(settings.cliAgyMode ? { agyMode: settings.cliAgyMode } : {}),
      };
      if (images.length) {
        if (def.inlineImages) spec.images = images;
        else spec.imagePaths = await Promise.all(images.map((img) => saveAttachment(dir, img)));
      }

      const r = await runCliTurn(provider, spec, {
        cwd: dir,
        signal: ctrl.signal,
        bridge,
        onEvent: (e) => dispatch(translator.handleCliEvent(e)),
      });
      aborted = r.aborted;
      if (!r.ok && !r.aborted) error = r.error || `${CLI_PROVIDERS[provider].label} 运行失败`;
      if (r.ok && r.sessionId) nativeId = r.sessionId;
      else if (error && resumedFrom && !r.text) {
        // The CLI may have lost that session: start fresh (with the transcript as context) next time.
        await setCliState(this.sessionId, null);
      }
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      this.ctrl = null;
    }

    dispatch(translator.finish(error !== undefined ? { aborted, error } : { aborted }));
    if (nativeId) {
      await setCliState(this.sessionId, { provider, nativeId, synced: st.messages.length }).catch(
        (e) => Zotero.logError(e),
      );
    }
  }

  /** Wait for the running turn (used before swapping engines). */
  async idle(): Promise<void> {
    await this.running;
  }
}
