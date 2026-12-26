import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

test("双引擎同路线复用，跨路线保留历史，只转发当前引擎的事件且不向 Codex 用户消息拼接记忆", async () => {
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
      export const isCliModel = id => id.includes(":");
      export const streamFn = async () => {};
      export const clampThinking = (_, level) => level;
      `,
    ],
    ["../memory", `export const readPromptMemory = async () => "【论文记忆】";`],
    ["../vision", "export const modelSupportsImages = () => false;"],
    ["../config", "export const getSettings = () => ({ cliAgyCatalog: '[]' });"],
    ["../prompts", "export const buildCliSystemPrompt = text => text;"],
    [
      "./workspace",
      `
      const sessions = new Map();
      export const ensurePaperWorkspace = async (_,system) => {if(system.includes("论文记忆"))throw new Error("记忆泄漏到工作区");return "/paper";};
      export const getCliState = async id => sessions.get(id);
      export const setCliState = async (id, state) => sessions.set(id, state);
      export const saveAttachment = async () => "/paper/image.png";
      `,
    ],
    [
      "./runner",
      `
      export async function runCliTurn(provider, spec, { onEvent }) {
        if(spec.prompt.includes("【论文记忆】"))throw new Error("用户消息不应包含记忆");
        const expected = provider === "claude-code" ? "精读论文【论文记忆】" : "精读论文";
        if(spec.systemPrompt!==expected)throw new Error("CLI 系统提示错误");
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
  const session = new EngineSession({
    sessionId: "s1",
    paper: { libraryID: 1, itemKey: "PAPER1" },
    systemPrompt: "精读论文",
    tools: [],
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
  session.setModel({ id: "deepseek-pro" }, "high");
  assert.equal(session.current, api);
  assert.equal(api.state.model.id, "deepseek-pro");
  assert.equal(api.state.thinkingLevel, "high");
  await api.prompt("追问");
  assert.deepEqual(events, ["agent_start", "agent_end"]);

  session.setModel({ id: "codex:gpt-5" }, "low");
  const cli = session.current;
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
  assert.equal(cli.state.model.id, "codex:gpt-5-mini");
  events.length = 0;
  await cli.prompt("第二轮");
  assert.equal(cli.state.messages.at(-1).content[0].text, "native-1");
  assert.deepEqual(events, ["agent_start", "agent_end"]);

  for (const model of ["agy:model", "claude-code:model"]) {
    session.setModel({ id: model }, "low");
    await cli.prompt("切换模型");
    assert.equal(cli.state.messages.at(-1).content[0].text, "首次回答");
    await cli.prompt("继续");
    assert.equal(cli.state.messages.at(-1).content[0].text, "native-1");
  }
  const transcript = structuredClone(cli.state.messages);
  session.setModel({ id: "deepseek-flash" }, "low");
  const active = session.current;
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
test("真实 pi Agent 只在本次模型请求中附加最新记忆", async (t) => {
  const requests: string[] = [];
  Object.assign(globalThis, {
    __memoryRequests: (messages: Parameters<typeof getCurrentSystemPrompt>[0]) =>
      requests.push(getCurrentSystemPrompt(messages)),
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "__memoryRequests");
  });
  const { EngineSession } = await bundleAndImport(
    "src/core/agents/engine-session.ts",
    new Map([
      ["./engine", "export class CliAgentEngine {}"],
      ["../vision", "export const modelSupportsImages=()=>false;"],
      [
        "../memory",
        'const samples=["样例记忆甲","样例记忆乙",""]; export const readPromptMemory=async()=>samples.shift();',
      ],
      [
        "../llm",
        `

 export const isCliModel=()=>false;
 export const clampThinking=(_,level)=>level;
 export const streamFn=(_,ctx)=>{
 globalThis.__memoryRequests(ctx.messages);
 return Object.assign([],{result:async()=>({role:"assistant",stopReason:"stop",content:[{type:"text",text:"回答"}],timestamp:1})});
 };
 `,
      ],
    ]),
  );
  const session = new EngineSession({
    sessionId: "m",
    paper: { libraryID: 1, itemKey: "ABCDEFGH" },
    systemPrompt: "精读论文",
    tools: [],
    messages: [],
    model: { id: "deepseek-flash" },
    thinkingLevel: "low",
    onEvent: () => {},
  });
  for (const question of ["一", "二", "三"]) await session.current.prompt(question);
  assert.equal(requests.length, 3);
  assert.match(requests[0] ?? "", /^精读论文\s*样例记忆甲$/);
  assert.match(requests[1] ?? "", /^精读论文\s*样例记忆乙$/);
  assert.equal(requests[2], "精读论文");
  assert.doesNotMatch(JSON.stringify(session.current.state.messages), /样例记忆/);
  session.dispose();
});
