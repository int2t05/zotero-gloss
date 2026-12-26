import { Agent } from "@earendil-works/pi-agent-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

test("双引擎同路线复用，跨路线保留历史且只转发当前引擎的事件", async () => {
  const stubs = new Map<string, string>([
    [
      "@earendil-works/pi-agent-core",
      `
      export class Agent {
        listeners = new Set();
        constructor({ initialState }) {
          this.state = { ...initialState, isStreaming: false, pendingToolCalls: new Set() };
        }
        subscribe(fn) {
          this.listeners.add(fn);
          return () => this.listeners.delete(fn);
        }
        async prompt(text) {
          for (const fn of this.listeners) fn({ type: "agent_start" });
          this.state.messages = [...this.state.messages, { role: "user", content: text }];
          for (const fn of this.listeners) fn({ type: "agent_end", messages: this.state.messages });
        }
        abort() {}
      }`,
    ],
    [
      "../llm",
      `
      export const isCliModel = id => id.startsWith("codex:");
      export const streamFn = async () => {};
      export const clampThinking = (_, level) => level;
      `,
    ],
    ["../vision", "export const modelSupportsImages = () => false;"],
    ["../config", "export const getSettings = () => ({ cliAgyCatalog: '[]' });"],
    ["../prompts", "export const buildCliSystemPrompt = text => text;"],
    [
      "./workspace",
      `
      const sessions = new Map();
      export const ensurePaperWorkspace = async () => "/paper";
      export const getCliState = async id => sessions.get(id);
      export const setCliState = async (id, state) => sessions.set(id, state);
      export const saveAttachment = async () => "/paper/image.png";
      `,
    ],
    [
      "./runner",
      `
      export async function runCliTurn(provider, spec, { onEvent }) {
        const text = spec.resumeId || "首次回答";
        onEvent({ type: "text", delta: text });
        return { ok: true, aborted: false, text, sessionId: "native-1" };
      }
      `,
    ],
  ]);
  const { EngineSession } = await bundleAndImport("src/core/agents/engine-session.ts", stubs, {
    fresh: true,
  });
  const events: string[] = [];
  const history = [{ role: "user", content: "已有问题", timestamp: 1 }];
  let enabled = false;
  const session = new EngineSession({
    sessionId: "s1",
    paper: { libraryID: 1, itemKey: "PAPER1" },
    systemPrompt: "精读论文",
    tools: { cli: () => [], pi: () => (enabled ? [{ name: "read" }] : []) },
    messages: [...history],
    model: { id: "deepseek-flash" },
    thinkingLevel: "low",
    onEvent: ({ type }: { type: string }) => {
      if (type === "agent_start" || type === "agent_end") events.push(type);
    },
  });

  const api = session.current;
  assert.equal(session.supportsImages, false);
  assert.deepEqual(api.state.messages, history);
  assert.equal(api.state.model.id, "deepseek-flash");
  assert.deepEqual(api.state.tools, []);
  enabled = true;
  session.setModel({ id: "deepseek-pro" }, "high");
  assert.deepEqual(api.state.tools, [{ name: "read" }]);
  enabled = false;
  session.refreshTools();
  assert.deepEqual(api.state.tools, []);
  enabled = true;
  session.refreshTools();
  assert.deepEqual(api.state.tools, [{ name: "read" }]);
  assert.equal(session.current, api);
  assert.equal(api.state.model.id, "deepseek-pro");
  assert.equal(api.state.thinkingLevel, "high");
  await api.prompt("追问");
  assert.deepEqual(events, ["agent_start", "agent_end"]);

  session.setModel({ id: "codex:gpt-5" }, "low");
  const cli = session.current;
  assert.deepEqual(cli.state.tools, []);
  assert.equal(session.supportsImages, true);
  assert.notEqual(cli, api);
  assert.deepEqual([...cli.state.messages], [...history, { role: "user", content: "追问" }]);
  events.length = 0;
  await api.prompt("旧 API 事件");
  assert.deepEqual(events, []);
  await cli.prompt("第一轮");
  assert.equal(cli.state.messages.at(-1).content[0].text, "首次回答");
  assert.deepEqual(events, ["agent_start", "agent_end"]);

  session.setModel({ id: "codex:gpt-5-mini" }, "medium");
  assert.equal(session.current, cli);
  session.refreshTools();
  assert.deepEqual(cli.state.tools, []);
  assert.equal(cli.state.model.id, "codex:gpt-5-mini");
  events.length = 0;
  await cli.prompt("第二轮");
  assert.equal(cli.state.messages.at(-1).content[0].text, "native-1");
  assert.deepEqual(events, ["agent_start", "agent_end"]);

  const transcript = structuredClone(cli.state.messages);
  session.setModel({ id: "deepseek-flash" }, "low");
  const active = session.current;
  assert.deepEqual(active.state.tools, [{ name: "read" }]);
  assert.equal(session.supportsImages, false);
  assert.notEqual(active, cli);
  assert.deepEqual(active.state.messages, transcript);
  events.length = 0;
  await cli.prompt("旧 CLI 事件");
  assert.deepEqual(events, []);
  await active.prompt("回到 API");
  assert.deepEqual(events, ["agent_start", "agent_end"]);
  session.dispose();
  events.length = 0;
  await active.prompt("关闭后的事件");
  assert.deepEqual(events, []);
});

test("pi 运行中撤权会终止当前快照，下一次请求不包含已撤销目录", async () => {
  const calls: string[][] = [];
  const signals: AbortSignal[] = [];
  Object.assign(globalThis, {
    __agent: Agent,
    __stream: (
      _: unknown,
      ctx: { messages: { toolsAdded?: { description: string }[] }[] },
      opts: { signal: AbortSignal },
    ) => {
      signals.push(opts.signal);
      calls.push(ctx.messages.flatMap((m) => m.toolsAdded?.map((t) => t.description) ?? []));
      const first = calls.length === 1;
      return {
        async *[Symbol.asyncIterator]() {},
        result: async () => ({
          role: "assistant",
          content: first
            ? [{ type: "toolCall", id: "t", name: "read", arguments: {} }]
            : [{ type: "text", text: "ok" }],
          stopReason: first ? "toolUse" : "stop",
          timestamp: 1,
        }),
      };
    },
  });
  const { EngineSession } = await bundleAndImport(
    "src/core/agents/engine-session.ts",
    new Map([
      ["@earendil-works/pi-agent-core", "export const Agent=globalThis.__agent"],
      [
        "../llm",
        "export const streamFn=globalThis.__stream; export const isCliModel=()=>false; export const clampThinking=(_,l)=>l;",
      ],
      ["../vision", "export const modelSupportsImages=()=>false;"],
      ["./engine", "export class CliAgentEngine{}"],
    ]),
  );
  let enabled = true;
  const session = new EngineSession({
    sessionId: "s2",
    paper: { libraryID: 1, itemKey: "PAPER1" },
    systemPrompt: "test",
    messages: [],
    model: { id: "api" },
    thinkingLevel: "low",
    tools: {
      cli: () => [],
      pi: () =>
        enabled
          ? [
              {
                name: "read",
                label: "read",
                description: "/private",
                parameters: { type: "object", properties: {} },
                execute: async () => ({ content: [], details: {} }),
              },
            ]
          : [],
    },
    onEvent: ({ type }: { type: string }) => {
      if (type === "tool_execution_end") {
        enabled = false;
        session.refreshTools();
      }
    },
  });
  await session.current.prompt("read");
  assert.equal(enabled, false);
  assert.equal(signals[0]?.aborted, true);
  assert.deepEqual(calls, [["/private"]]);
  await session.current.prompt("retry");
  assert.deepEqual(calls, [["/private"], []]);
  session.dispose();
});
