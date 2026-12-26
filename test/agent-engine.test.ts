import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import {
  extractEngineSnapshot,
  filterVisibleMessages,
} from "../src/core/runtime/agents/engine-types.ts";
import { CliEventTranslator } from "../src/core/runtime/agents/event-translator.ts";
import { invalidateSearchPath, withProcessTimeout } from "../src/core/runtime/agents/proc.ts";

const root = path.resolve(import.meta.dirname, "..");

interface AgyLifecycleModule {
  ensureAgyPluginReady: () => Promise<void>;
  uninstallAgyPlugin: () => Promise<void>;
  setCaptureHandler: (
    fn: (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>,
  ) => void;
}

/** 内存打包真实 runner.ts 与 agy.ts，仅 stub 宿主配置/桥接/子进程边界。 */
async function loadAgyLifecycle(): Promise<AgyLifecycleModule> {
  const stubs = new Map<string, string>([
    [
      "../../platform/config",
      `export const getSettings = () => ({ cliClaudePath: "", cliCodexPath: "", cliAgyPath: "", cliAgyCatalog: "[]", cliAgyMode: "auto", cliIsolateConfig: false }); export const saveSettings = () => {};`,
    ],
    ["../../platform/events", `export const globalEvents = { emit() {} };`],
    [
      "../mcp/bridge",
      `export const agyToken = () => "tok"; export const mcpUrl = (t) => "http://127.0.0.1/gloss/mcp/" + t; export const openRun = () => ({ url: "u", close() {} }); export const setAgyRun = () => {};`,
    ],
    [
      "./workspace",
      `export const AGY_PLUGIN_NAME = "gloss"; export const saveAttachment = async () => ""; export const workspaceRoot = () => "/tmp"; export const writeAgyPlugin = async () => "/tmp/gloss";`,
    ],
    [
      "./proc",
      `
      let handler = async () => ({ code: 0, stdout: "[]", stderr: "" });
      export const calls = [];
      export const setCaptureHandler = (fn) => { handler = fn; };
      export const resolveExecutable = async () => "/usr/bin/agy";
      export const runCapture = async (cmd, args) => { calls.push([cmd, ...args]); return handler(cmd, args); };
      export const spawn = async () => { throw new Error("unexpected spawn"); };
      export const spawnInteractive = async () => { throw new Error("unexpected spawnInteractive"); };
      `,
    ],
  ]);

  const entry = `
    export * from "./src/core/runtime/agents/runner.ts";
    export { uninstallAgyPlugin, installAgyPlugin, agyPluginStatus } from "./src/core/runtime/agents/agy.ts";
    export { calls, setCaptureHandler } from "./src/core/runtime/agents/proc.ts";
  `;

  const res = await esbuild.build({
    stdin: { contents: entry, resolveDir: root, loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-agy-deps",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) => {
            if (args.path === "./src/core/runtime/agents/proc.ts")
              return { path: "./proc", namespace: "stub" };
            if (stubs.has(args.path)) return { path: args.path, namespace: "stub" };
            return null;
          });
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
            const contents = stubs.get(args.path);
            if (contents === undefined) throw new Error(`Missing stub for ${args.path}`);
            return { contents, loader: "js" };
          });
        },
      },
    ],
  });

  const first = res.outputFiles[0];
  assert.ok(first !== undefined);
  const code = first.text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

describe("engine-types helpers", () => {
  it("extracts snapshot fields cleanly from engine state", () => {
    const snap = extractEngineSnapshot({
      systemPrompt: "sys",
      model: { id: "deepseek-flash" },
      thinkingLevel: "high",
      tools: [],
      messages: [],
      isStreaming: true,
      streamingMessage: { role: "assistant", content: [] },
      pendingToolCalls: new Set(["call-1", "call-2"]),
    });
    assert.deepEqual(snap, {
      isStreaming: true,
      hasStreamingMessage: true,
      pendingTools: ["call-1", "call-2"],
      modelId: "deepseek-flash",
      thinkingLevel: "high",
    });
  });

  it("hides streamingMessage when not streaming", () => {
    const snap = extractEngineSnapshot({
      systemPrompt: "",
      model: undefined,
      thinkingLevel: "",
      tools: [],
      messages: [],
      isStreaming: false,
      streamingMessage: { role: "assistant" },
      pendingToolCalls: new Set(),
    });
    assert.equal(snap.hasStreamingMessage, false);
    assert.equal(snap.modelId, "");
  });

  it("filters out system messages", () => {
    const out = filterVisibleMessages([
      { role: "system", content: "s" },
      { role: "user", content: "u" },
      { role: "assistant", content: "a" },
    ]);
    assert.equal(out.length, 2);
    assert.deepEqual(
      out.map((m) => m.role),
      ["user", "assistant"],
    );
  });
});

describe("CliEventTranslator", () => {
  const collectCommitted = (events: AgentEvent[]): AgentMessage[] =>
    events
      .filter((e): e is Extract<AgentEvent, { type: "message_end" }> => e.type === "message_end")
      .map((e) => e.message);

  it("merges interleaved thinking/text and pairs tool calls with results", () => {
    const pending = new Set<string>();
    const tr = new CliEventTranslator({
      provider: "codex",
      modelId: "codex:m",
      pendingToolCalls: pending,
      now: () => 100,
    });
    const all: AgentEvent[] = [];
    const userMsg = { role: "user" as const, content: "hi", timestamp: 1 };

    all.push(...tr.start(userMsg));
    all.push(...tr.handleCliEvent({ type: "thinking", delta: "let me " }));
    all.push(...tr.handleCliEvent({ type: "thinking", delta: "check" }));
    all.push(...tr.handleCliEvent({ type: "text", delta: "calling tool" }));
    all.push(...tr.toolStart({ id: "t1", name: "read", args: { p: 1 } }));
    assert.ok(pending.has("t1"));

    // 工具返回前，再来的文本会先触发切分；或者此处先等工具返回
    all.push(
      ...tr.toolEnd(
        { id: "t1", name: "read", args: {} },
        [{ type: "text", text: "ok" }],
        { src: "mcp" },
        false,
      ),
    );
    assert.equal(pending.size, 0);

    // 新消息开头的空白会被裁掉
    all.push(...tr.handleCliEvent({ type: "text", delta: "\n\n  done" }));
    all.push(...tr.finish());

    const msgs = collectCommitted(all);
    assert.equal(msgs.length, 4);
    const [m0, m1, m2, m3] = msgs;
    assert.equal(m0?.role, "user");
    if (m1?.role !== "assistant") assert.fail("expected assistant message at index 1");
    assert.equal(m1.stopReason, "toolUse");
    assert.deepEqual(m1.content, [
      { type: "thinking", thinking: "let me check" },
      { type: "text", text: "calling tool" },
      { type: "toolCall", id: "t1", name: "read", arguments: { p: 1 } },
    ]);
    if (m2?.role !== "toolResult") assert.fail("expected toolResult message at index 2");
    assert.equal(m2.toolCallId, "t1");
    if (m3?.role !== "assistant") assert.fail("expected assistant message at index 3");
    assert.equal(m3.stopReason, "stop");
    assert.deepEqual(m3.content, [{ type: "text", text: "done" }]);
    assert.equal(all[all.length - 1]?.type, "agent_end");
  });

  it("flushes only after all concurrent tool calls finish", () => {
    const pending = new Set<string>();
    const tr = new CliEventTranslator({
      provider: "agy",
      modelId: "agy:m",
      pendingToolCalls: pending,
      now: () => 200,
    });
    const events: AgentEvent[] = [];
    events.push(...tr.start());
    events.push(...tr.toolStart({ id: "a", name: "t1", args: {} }));
    events.push(...tr.toolStart({ id: "b", name: "t2", args: {} }));
    events.push(
      ...tr.toolEnd({ id: "a", name: "t1", args: {} }, [{ type: "text", text: "r1" }], {}, false),
    );
    assert.equal(collectCommitted(events).length, 0);
    assert.deepEqual([...pending], ["b"]);

    events.push(
      ...tr.toolEnd({ id: "b", name: "t2", args: {} }, [{ type: "text", text: "r2" }], {}, false),
    );
    const msgs = collectCommitted(events);
    assert.equal(msgs.length, 3);
    assert.deepEqual(
      msgs.map((m) => m.role),
      ["assistant", "toolResult", "toolResult"],
    );
    assert.deepEqual(
      msgs.slice(1).map((m) => (m.role === "toolResult" ? m.toolCallId : undefined)),
      ["a", "b"],
    );

    // 切分后空尾消息在正常 finish 时不会额外落盘
    const endEvents = tr.finish();
    assert.equal(collectCommitted(endEvents).length, 0);
  });

  it("synthesizes missing tool results and splits partial message on abort/error", () => {
    const pending = new Set<string>();
    const tr = new CliEventTranslator({
      provider: "claude-code",
      modelId: "claude-code",
      pendingToolCalls: pending,
      now: () => 300,
    });
    const events: AgentEvent[] = [];
    events.push(...tr.start());
    events.push(
      ...tr.handleCliEvent({ type: "tool_start", id: "n1", name: "Bash", args: { cmd: "ls" } }),
    );
    events.push(...tr.finish({ aborted: true, error: "已停止" }));

    const msgs = collectCommitted(events);
    assert.equal(pending.size, 0);
    assert.equal(msgs.length, 3);
    const [m0, m1, m2] = msgs;
    if (m0?.role !== "assistant") assert.fail("expected assistant message at index 0");
    assert.equal(m0.stopReason, "toolUse");
    if (m1?.role !== "toolResult") assert.fail("expected toolResult message at index 1");
    assert.equal(m1.isError, true);
    const firstBlock = m1.content[0];
    if (firstBlock?.type !== "text") assert.fail("expected text block in toolResult");
    assert.equal(firstBlock.text, "aborted");
    if (m2?.role !== "assistant") assert.fail("expected assistant message at index 2");
    assert.equal(m2.stopReason, "aborted");
    assert.equal(m2.errorMessage, "已停止");
  });

  it("maps native tool_end empty output to placeholder with native details", () => {
    const tr = new CliEventTranslator({ provider: "codex", modelId: "codex:m", now: () => 400 });
    const events: AgentEvent[] = [];
    events.push(...tr.start());
    events.push(...tr.handleCliEvent({ type: "tool_start", id: "n1", name: "Shell", args: {} }));
    events.push(
      ...tr.handleCliEvent({
        type: "tool_end",
        id: "n1",
        name: "Shell",
        output: "",
        isError: false,
      }),
    );

    const msgs = collectCommitted(events);
    const m1 = msgs[1];
    if (m1?.role !== "toolResult") assert.fail("expected toolResult message at index 1");
    const firstBlock = m1.content[0];
    if (firstBlock?.type !== "text") assert.fail("expected text block in toolResult");
    assert.equal(firstBlock.text, "(no output)");
    assert.deepEqual(m1.details, { native: true });
  });

  it("surfaces CLI notice events as visible assistant text instead of dropping them", () => {
    const tr = new CliEventTranslator({ provider: "agy", modelId: "agy:default", now: () => 500 });
    const events: AgentEvent[] = [];
    events.push(...tr.start());
    events.push(...tr.handleCliEvent({ type: "notice", message: "rate limit warning" }));
    events.push(...tr.finish());

    const msgs = collectCommitted(events);
    assert.equal(msgs.length, 1);
    const m0 = msgs[0];
    if (m0?.role !== "assistant") assert.fail("expected assistant message at index 0");
    const text = m0.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    assert.match(text, /rate limit warning/);
  });
});

describe("proc timeout & PATH cache helpers", () => {
  it("returns value without killing on normal completion", async () => {
    let killed = 0;
    const out = await withProcessTimeout(
      () => killed++,
      5000,
      async () => "ok",
    );
    assert.equal(out, "ok");
    assert.equal(killed, 0);
  });

  it("kills process and rethrows on rejection", async () => {
    let killed = 0;
    await assert.rejects(
      withProcessTimeout(
        () => killed++,
        5000,
        async () => {
          throw new Error("boom");
        },
      ),
      /boom/,
    );
    assert.equal(killed, 1);
  });

  it("kills process when timeout fires", async () => {
    let killed = 0;
    await withProcessTimeout(
      () => killed++,
      20,
      () => new Promise<void>((resolve) => setTimeout(resolve, 60)),
    );
    assert.equal(killed, 1);
  });

  it("exposes invalidateSearchPath", () => {
    assert.doesNotThrow(() => invalidateSearchPath());
  });
});

describe("agy plugin ready cache lifecycle", () => {
  it("caches installed state and invalidates it after uninstallAgyPlugin()", async () => {
    const mod = await loadAgyLifecycle();
    let listCalls = 0;
    mod.setCaptureHandler(async (_cmd: string, args: string[]) => {
      if (args[0] === "plugin" && args[1] === "list") {
        listCalls++;
        return { code: 0, stdout: JSON.stringify([{ name: "gloss", enabled: true }]), stderr: "" };
      }
      return { code: 0, stdout: "uninstalled", stderr: "" };
    });

    await mod.ensureAgyPluginReady();
    await mod.ensureAgyPluginReady();
    assert.equal(listCalls, 1, "已安装状态应被缓存");

    await mod.uninstallAgyPlugin();

    mod.setCaptureHandler(async (_cmd: string, args: string[]) => {
      if (args[0] === "plugin" && args[1] === "list") {
        listCalls++;
        return { code: 0, stdout: JSON.stringify([]), stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

    await assert.rejects(mod.ensureAgyPluginReady(), /还没有安装 Zotero 工具插件/);
    assert.equal(listCalls, 2, "uninstallAgyPlugin() 后必须重新检查就绪状态");
  });
});
