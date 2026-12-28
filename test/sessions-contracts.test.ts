import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { resolveApiDefault } from "../src/shared/api-models.ts";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

interface FakeSessionMeta {
  id: string;
  libraryID: number;
  itemKey: string;
  paperTitle: string;
  title: string;
  model: string;
  created: number;
  updated: number;
  messageCount: number;
}

interface FakeMessage {
  role: string;
  toolName?: string;
  content: string | Array<{ type: string; thinking?: string; text?: string }>;
  stopReason?: string;
}

interface FakeAgentEvent {
  type: string;
  message?: FakeMessage;
}

interface CompleteTextInput {
  messages: Array<{ content: string }>;
}

/** 构造内存版 store/Agent/LLM 测试桩，暴露外部状态观测口。 */
function createSessionHarness() {
  const sessions = new Map<string, FakeSessionMeta>();
  const activeByPaper = new Map<string, string>();
  const titleLocks = new Set<string>();
  const messagesBySession = new Map<string, FakeMessage[]>();
  const appliedTitles: Array<{ id: string; title: string }> = [];
  const agentListeners = new Set<(e: FakeAgentEvent) => void>();
  let seq = 0;

  let settings: {
    model: string;
    quickModel: string;
    thinkingLevel: string;
    replyLanguage: string;
    turbo?: boolean;
    writeTools?: string;
  } = {
    model: "m",
    quickModel: "m",
    thinkingLevel: "low",
    replyLanguage: "简体中文",
  };
  let completeTextImpl: (
    input: CompleteTextInput,
    opts?: { signal?: AbortSignal },
  ) => Promise<string> = async () => JSON.stringify({ title: "自动标题" });

  const state = {
    events: [] as unknown[],
    files: [] as { name: string; extension: string; content: string }[],
    listAllCalls: [] as unknown[],
    promptCalls: [] as Array<{ ref: unknown; caps: unknown }>,
    localToolsEnabled: false,
    cancel: false,
    sessions,
    activeByPaper,
    titleLocks,
    messagesBySession,
    appliedTitles,
    getSettings: () => settings,
    setSettings: (next: Partial<typeof settings>) => {
      settings = { ...settings, ...next };
    },
    setCompleteText: (fn: typeof completeTextImpl) => {
      completeTextImpl = fn;
    },
    emitAgentEvent: (ev: FakeAgentEvent) => {
      for (const fn of [...agentListeners]) fn(ev);
    },
    registerAgentListener: (fn: (e: FakeAgentEvent) => void) => {
      agentListeners.add(fn);
      return () => {
        agentListeners.delete(fn);
      };
    },
    newId: () => `s${++seq}`,
    runCompleteText: (input: CompleteTextInput, opts?: { signal?: AbortSignal }) =>
      completeTextImpl(input, opts),
  };

  Reflect.set(globalThis, "__glossSessionHarness", state);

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
        async waitForIdle() {}
        async prompt() {}
        async continue() {}
      }
      `,
    ],
    [
      "./engine",
      `export class CliAgentEngine { constructor(_id, _paper, opts) { this.state = { model: opts.model, thinkingLevel: opts.thinkingLevel, messages: opts.messages || [], isStreaming: false, pendingToolCalls: new Set() }; } subscribe() { return () => {}; } abort() {} async prompt() {} async continue() {} }`,
    ],
    [
      "../runtime/agents/engine-types",
      `
      export const extractEngineSnapshot = (st) => ({
        modelId: String(st.model?.id ?? ""),
        thinkingLevel: st.thinkingLevel || "low",
        isStreaming: !!st.isStreaming,
        hasStreamingMessage: false,
        pendingTools: [],
      });
      export const filterVisibleMessages = (m) => m;
      `,
    ],
    [
      "../platform/config",
      `export const getSettings = () => globalThis.__glossSessionHarness.getSettings();`,
    ],
    [
      "../runtime/llm",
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
      export const isCliModel = (id) => String(id).includes(":");
      export const streamFn = async () => {};
      `,
    ],
    [
      "../pdf/paper",
      `
      export const getItem = (r) => ({ key: r.itemKey, libraryID: r.libraryID });
      export const paperKey = (r) => r.libraryID + "/" + r.itemKey;
      export const paperTitle = (it) => "Paper " + it.key;
      `,
    ],
    [
      "../prompts",
      `export const buildSystemPrompt = (ref, caps) => { globalThis.__glossSessionHarness.promptCalls.push({ ref, caps }); return ""; };`,
    ],
    [
      "../integrations",
      `export const buildTools = () => []; export const localTools = () => globalThis.__glossSessionHarness.localToolsEnabled ? [{ name: "read" }] : [];`,
    ],
    [
      "../pdf/vision",
      `export const NO_VISION_MODEL_ERROR = "no vision"; export const visionModelId = () => "v";`,
    ],
    ["../../pdf/vision", `export const modelSupportsImages = () => true;`],
    [
      "../platform/events",
      `
 export class Emitter {
 listeners=new Set();
 on(fn){this.listeners.add(fn);return ()=>this.listeners.delete(fn)}
 emit(event){for(const fn of this.listeners)fn(event)}
 clear(){this.listeners.clear()}
 }
 export const globalEvents={emit:event=>globalThis.__glossSessionHarness.events.push(event)};
 `,
    ],
    [
      "../platform/ui/save-file",
      `
 export const saveReadingFile=async(name,extension,content)=>{
 const h=globalThis.__glossSessionHarness;
 if(h.cancel)return false;
 h.files.push({name,extension,content});return true;
 };
 export const saveFilesToDirectory=async files=>{
 globalThis.__glossSessionHarness.files.push(...files);return files.length;
 };
 `,
    ],
    [
      "./store",
      `
      const h = () => globalThis.__glossSessionHarness;
      export const listAllSessions=async opts=>{
        h().listAllCalls.push(opts);
        return [...h().sessions.values()].filter(m=>!opts?.query||m.title.includes(opts.query));
      };
 export const listEmptySessionIds=async()=>[...h().sessions.values()].filter(m=>!m.messageCount).map(m=>m.id);
 export const deleteSessions=async ids=>{
 const rows=ids.map(id=>h().sessions.get(id)).filter(Boolean);
 for(const id of ids)h().sessions.delete(id);
 return rows;
 };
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
        if (h().activeByPaper.get(pKey) === id) h().activeByPaper.delete(pKey);
      };
      export const isTitleLocked = async (id) => h().titleLocks.has(id);
      export const applyAutoTitle = async (id, title) => {
        h().appliedTitles.push({ id, title });
        const m = h().sessions.get(id);
        if (m) m.title = title;
        h().titleLocks.add(id);
      };
      `,
    ],
  ]);

  const hadPrevZotero = Object.hasOwn(globalThis, "Zotero");
  const prevZotero: unknown = Reflect.get(globalThis, "Zotero");
  Reflect.set(globalThis, "Zotero", {
    Items: { get: () => null },
    logError: () => {},
    debug: () => {},
  });

  const cleanup = () => {
    Reflect.deleteProperty(globalThis, "__glossSessionHarness");
    if (hadPrevZotero) Reflect.set(globalThis, "Zotero", prevZotero);
    else Reflect.deleteProperty(globalThis, "Zotero");
  };

  return { state, stubs, cleanup };
}

function makeTranscript(): FakeMessage[] {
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
  it("排队按会话隔离，删除和立即发送保留其余消息顺序", async () => {
    const h = createSessionHarness();
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const ref = { libraryID: 1, itemKey: "PAPER1" };
      const rt = await mgr.open((await mgr.create(ref)).id);
      const sent: string[] = [];
      let finish = () => {};
      rt.agent.prompt = (text: string) =>
        new Promise<void>((resolve) => {
          sent.push(text);
          rt.agent.state.isStreaming = true;
          finish = () => {
            rt.agent.state.isStreaming = false;
            resolve();
          };
        });
      await rt.send("当前");
      for (const text of ["甲", "乙", "丙", "丁"]) await rt.send(text);
      const other = await mgr.open((await mgr.create(ref)).id);
      assert.deepEqual(other.snapshot().queued, []);
      const queued = rt.snapshot().queued;
      assert.deepEqual(
        queued.map((m: { text: string }) => m.text),
        ["甲", "乙", "丙", "丁"],
      );
      rt.removeQueued(queued[1].id);
      rt.sendNow(queued[3].id);
      assert.equal(rt.agent.state.isStreaming, false);
      assert.deepEqual(sent, ["当前"]);
      for (const next of ["丁", "甲", "丙"]) {
        finish();
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(sent.at(-1), next);
      }
      assert.deepEqual(sent, ["当前", "丁", "甲", "丙"]);
      assert.deepEqual(rt.snapshot().queued, []);
      await rt.send("关闭后不再发送");
      await mgr.dispose();
      finish();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(sent.length, 4);
    } finally {
      h.cleanup();
    }
  });

  it("引擎异步拒绝时仅恢复未接收的待发消息", async () => {
    const h = createSessionHarness();
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const rt = await mgr.open((await mgr.create({ libraryID: 1, itemKey: "PAPER1" })).id);
      let finish = () => {};
      const attempts: string[] = [];
      rt.agent.prompt = async (text: string) => {
        attempts.push(text);
        if (text === "当前")
          return new Promise<void>((resolve) => {
            finish = resolve;
          });
        if (attempts.length === 2) throw new Error("接收失败");
        rt.agent.state.messages.push({ role: "user", content: text });
        throw new Error("生成失败");
      };
      await rt.send("当前");
      await rt.send("甲");
      await rt.send("乙");
      finish();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(attempts, ["当前", "甲"]);
      const first = rt.snapshot().queued[0];
      assert.match(first.error, /接收失败/);
      rt.sendNow(first.id);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(attempts, ["当前", "甲", "甲", "乙"]);
      assert.deepEqual(rt.snapshot().queued, []);
      await mgr.dispose();
    } finally {
      h.cleanup();
    }
  });

  it("立即发送优先于被中断后恢复的未接收消息", async () => {
    const h = createSessionHarness();
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const rt = await mgr.open((await mgr.create({ libraryID: 1, itemKey: "PAPER1" })).id);
      const attempts: string[] = [];
      rt.agent.prompt = async (text: string) => {
        attempts.push(text);
        if (text === "甲") {
          rt.agent.state.isStreaming = true;
          return new Promise<void>((_, reject) => {
            rt.agent.abort = () => {
              rt.agent.state.isStreaming = false;
              reject(new Error("已中断"));
            };
          });
        }
      };
      await Promise.all(["当前", "甲", "乙", "丙"].map((text) => rt.send(text)));
      assert.deepEqual(attempts, ["当前", "甲"]);
      rt.sendNow(rt.snapshot().queued[1].id);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(attempts, ["当前", "甲", "丙"]);
      const remaining = rt.snapshot().queued;
      assert.deepEqual(
        remaining.map((m: { text: string }) => m.text),
        ["甲", "乙"],
      );
      assert.match(remaining[0].error, /已中断/);
      await mgr.dispose();
    } finally {
      h.cleanup();
    }
  });

  it("撤销指定用户消息后重载仅保留此前轮次，拒绝非用户和旧快照", async () => {
    const h = createSessionHarness();
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const { id } = await mgr.create({ libraryID: 1, itemKey: "UNDO" });
      h.state.messagesBySession.set(id, [
        ...makeTranscript(),
        { role: "user", content: "**撤销**" },
        ...makeTranscript(),
      ]);
      const rt = await mgr.open(id);
      const { version } = rt.snapshot();
      await assert.rejects(rt.undo(1, version));
      rt.agent.state.isStreaming = true;
      await rt.send("暂存");
      const before = rt.snapshot();
      await assert.rejects(rt.undo(2, version), /请先处理待发消息/);
      assert.deepEqual(rt.snapshot(), before);
      rt.removeQueued(before.queued[0].id);
      const pending = rt.undo(2, version);
      await assert.rejects(rt.send("并发追问"), /正在撤销/);
      assert.equal(await pending, "**撤销**");
      assert.equal(rt.snapshot().isStreaming, false);
      assert.deepEqual(rt.snapshot().messages, makeTranscript());
      await assert.rejects(rt.undo(0, version));
      await mgr.dispose();
      const reopened = new SessionManager(() => null);
      const snap = (await reopened.open(id)).snapshot();
      assert.deepEqual(snap.messages, makeTranscript());
      assert.equal(snap.meta.messageCount, 2);
      await reopened.dispose();
    } finally {
      h.cleanup();
    }
  });

  it("撤销进行中调用 sendNow 不得清错误或重复中止引擎", async () => {
    const h = createSessionHarness();
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const { id } = await mgr.create({ libraryID: 1, itemKey: "UNDO_SENDNOW" });
      h.state.messagesBySession.set(id, makeTranscript());
      const rt = await mgr.open(id);
      const { version } = rt.snapshot();
      let finishCurrent = () => {};
      let releaseIdle = () => {};
      let abortCalls = 0;
      rt.agent.waitForIdle = () =>
        new Promise<void>((resolve) => {
          releaseIdle = resolve;
        });
      rt.agent.prompt = async (text: string) => {
        if (text === "当前") {
          rt.agent.state.isStreaming = true;
          return new Promise<void>((resolve) => {
            finishCurrent = () => {
              rt.agent.state.isStreaming = false;
              resolve();
            };
          });
        }
        rt.agent.state.isStreaming = true;
        return new Promise<void>((_, reject) => {
          rt.agent.abort = () => {
            abortCalls++;
            reject(new Error("已中断"));
          };
        });
      };
      await rt.send("当前");
      await rt.send("甲");
      finishCurrent();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(rt.snapshot().queued, []);

      // 队列已空但“甲”仍在执行：undo 置位 undoing 并中止“甲”，track 将其带错误回填队列。
      const undoPromise = rt.undo(0, version);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(abortCalls, 1);
      const requeued = rt.snapshot().queued;
      assert.equal(requeued.length, 1);
      assert.match(requeued[0]?.error ?? "", /已中断/);

      rt.sendNow(requeued[0].id);
      assert.equal(abortCalls, 1);
      assert.match(rt.snapshot().queued[0]?.error ?? "", /已中断/);

      rt.agent.state.isStreaming = false;
      releaseIdle();
      assert.equal(await undoPromise, makeTranscript()[0]?.content);
      await mgr.dispose();
    } finally {
      h.cleanup();
    }
  });

  it("多会话切换保持活跃指针、列表与跨论文隔离一致", async () => {
    const h = createSessionHarness();
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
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

  it("自动标题：未锁定会话在 agent_end 后生成一次并锁定，已锁定会话跳过", async () => {
    const h = createSessionHarness();
    let calls = 0;
    h.state.setCompleteText(async () => {
      calls++;
      return '```json\n{"title": "结构化脉络锚定研究"}\n```';
    });

    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const p = { libraryID: 1, itemKey: "TITLE1" };
      const meta = await mgr.create(p);
      h.state.messagesBySession.set(meta.id, makeTranscript());

      const rt = await mgr.open(meta.id);
      h.state.emitAgentEvent({ type: "agent_end" });
      mock.timers.tick(2600);
      for (let i = 0; i < 10 && h.state.appliedTitles.length === 0; i++) {
        await new Promise((r) => setImmediate(r));
      }

      assert.equal(calls, 1);
      assert.equal(rt.snapshot().meta.title, "结构化脉络锚定研究");
      assert.equal(h.state.titleLocks.has(meta.id), true);
      assert.deepEqual(h.state.appliedTitles, [{ id: meta.id, title: "结构化脉络锚定研究" }]);

      // 再次触发 agent_end 时标题已锁定，不应再调用模型
      h.state.emitAgentEvent({ type: "agent_end" });
      mock.timers.tick(2600);
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setImmediate(r));
      }
      assert.equal(calls, 1);

      await mgr.dispose();
    } finally {
      mock.timers.reset();
      h.cleanup();
    }
  });

  it("自动标题异步竞态：生成期间手动重命名锁定后，晚返回结果被丢弃", async () => {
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
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const p = { libraryID: 1, itemKey: "RACE1" };
      const meta = await mgr.create(p);
      h.state.messagesBySession.set(meta.id, makeTranscript());

      await mgr.open(meta.id);
      h.state.emitAgentEvent({ type: "agent_end" });
      mock.timers.tick(2600);

      for (let i = 0; i < 10 && calls === 0; i++) {
        await new Promise((r) => setImmediate(r));
      }
      assert.equal(calls, 1);

      // 在旧请求返回前，外部手动重命名并锁定标题
      await mgr.rename(meta.id, "手动重命名");

      resolveStale(JSON.stringify({ title: "过期自动标题" }));
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setImmediate(r));
      }

      assert.equal(h.state.sessions.get(meta.id)?.title, "手动重命名");
      assert.equal(h.state.appliedTitles.length, 0);

      await mgr.dispose();
    } finally {
      mock.timers.reset();
      h.cleanup();
    }
  });

  it("自动标题：对话文本过短时不发起模型请求", async () => {
    const h = createSessionHarness();
    let calls = 0;
    h.state.setCompleteText(async () => {
      calls++;
      return JSON.stringify({ title: "不应生成" });
    });

    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const p = { libraryID: 1, itemKey: "SHORT1" };
      const meta = await mgr.create(p);
      h.state.messagesBySession.set(meta.id, [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ]);

      await mgr.open(meta.id);
      h.state.emitAgentEvent({ type: "agent_end" });
      mock.timers.tick(2600);
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setImmediate(r));
      }
      assert.equal(calls, 0);
      assert.equal(h.state.appliedTitles.length, 0);

      await mgr.dispose();
    } finally {
      mock.timers.reset();
      h.cleanup();
    }
  });

  it("dispose 清理待触发的 emit/标题定时器、中止在途请求并拒绝后续 send", async () => {
    const h = createSessionHarness();
    let completeCalls = 0;
    h.state.setCompleteText(async () => {
      completeCalls++;
      return JSON.stringify({ title: "不应生成" });
    });

    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
      const mgr = new SessionManager(() => null);
      const p = { libraryID: 1, itemKey: "DISP1" };
      const meta = await mgr.create(p);
      h.state.messagesBySession.set(meta.id, makeTranscript());

      const rt = await mgr.open(meta.id);
      let emitted = 0;
      rt.changes.on(() => {
        emitted++;
      });

      // 触发 agent_end：会调度 40ms emit 定时器与 2500ms 标题定时器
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
    const zotero = Reflect.get(globalThis, "Zotero");
    assert.ok(typeof zotero === "object" && zotero !== null);
    Object.assign(zotero, {
      Libraries: { userLibraryID: 1 },
      File: { pathToFile: () => ({ exists: () => false }) },
      DataDirectory: { dir: "data" },
    });
    Object.assign(globalThis, {
      PathUtils: { join: (...parts: string[]) => parts.join("/") },
      IOUtils: { exists: async () => true, readUTF8: async () => "已有记忆" },
    });
    const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
    const manager = new SessionManager(() => null);
    const ref = { libraryID: 1, itemKey: "ABCDEFGH" };
    const { id } = await manager.create(ref);
    h.state.messagesBySession.set(id, makeTranscript());
    const runtime = await manager.open(id);
    // 锁定标题以隔离记忆沉淀与自动起标题逻辑
    h.state.titleLocks.add(id);
    const sent: string[] = [];
    h.state.setCompleteText(async (input) => {
      const first = input.messages[0];
      assert.ok(first !== undefined);
      sent.push(first.content);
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

it("管理跨文献会话时按论文通知，保护忙碌会话并导出快照", async () => {
  const h = createSessionHarness();
  try {
    const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
    const mgr = new SessionManager(() => null);
    const ref = { libraryID: 1, itemKey: "P" };
    const create = async (libraryID = 1) =>
      (await mgr.create({ ...ref, libraryID }, { activate: false })).id;
    const a = await create(),
      b = await create(),
      c = await create(2),
      d = await create();
    await mgr.rename(a, "测试");
    const listQuery = { filter: "current", currentPaper: ref, query: "测试" };
    assert.deepEqual(
      (await mgr.listAll(listQuery)).map((m: FakeSessionMeta) => m.id),
      [a],
    );
    assert.deepEqual(h.state.listAllCalls, [listQuery]);
    h.state.messagesBySession.set(a, [
      { role: "user", content: "快照" },
      { role: "toolResult", toolName: "lookup", content: [{ type: "text", text: "工具细节" }] },
    ]);
    const rt = await mgr.open(a);
    h.state.messagesBySession.delete(a);
    const busy = await mgr.open(b);
    busy.agent.state.isStreaming = true;
    const pending = await mgr.open(c);
    pending.agent.state.isStreaming = true;
    await pending.send("排队");
    pending.agent.state.isStreaming = false;
    assert.equal(pending.snapshot().queued.length, 1);
    // 内存已提交但 DB messageCount 仍为 0 的会话也不应被当成空会话清理。
    const unflushed = await mgr.open(d);
    unflushed.agent.state.messages.push({ role: "user", content: "未落盘" });
    h.state.emitAgentEvent({ type: "message_end", message: { role: "user", content: "未落盘" } });
    assert.equal(unflushed.snapshot().meta.messageCount, 0);
    assert.equal(unflushed.snapshot().messages.length, 1);
    await create();
    assert.equal(await mgr.removeEmpty(), 1);
    assert.deepEqual([...h.state.sessions.keys()], [a, b, c, d]);
    assert.equal(await mgr.exportMarkdown(["missing"]), 0);
    assert.equal(await mgr.exportMarkdown([a, a, ""]), 1);
    assert.equal(h.state.files[0]?.name, "测试");
    assert.equal(h.state.files[0]?.extension, "md");
    assert.match(h.state.files[0]?.content ?? "", /快照/);
    assert.doesNotMatch(h.state.files[0]?.content ?? "", /工具细节/);
    assert.equal(await mgr.exportMarkdown([a], { includeTools: true }), 1);
    assert.match(h.state.files[1]?.content ?? "", /工具细节/);
    assert.equal(await mgr.exportMarkdown([a, b]), 1);
    assert.match(h.state.files[2]?.content ?? "", /^# 会话导出（2 条）/);
    assert.equal(await mgr.exportMarkdown([a, b], { mode: "separate" }), 2);
    assert.equal(h.state.files.length, 5);
    assert.equal(h.state.files[3]?.name, "测试");
    assert.equal(h.state.files[3]?.extension, "md");
    assert.match(h.state.files[3]?.content ?? "", /^# 测试\n/);
    assert.equal(h.state.files[4]?.name, "新会话");
    assert.equal(h.state.files[4]?.extension, "md");
    assert.match(h.state.files[4]?.content ?? "", /^# 新会话\n/);
    h.state.cancel = true;
    assert.equal(await mgr.exportMarkdown([a]), 0);
    h.state.events.length = 0;
    assert.equal(await mgr.removeMany([a, a, b, c, d, ""]), 4);
    assert.equal(await mgr.removeMany([a]), 0);
    assert.deepEqual(h.state.events, [
      { type: "sessions-changed", ...ref },
      { type: "sessions-changed", ...ref, libraryID: 2 },
    ]);
    await assert.rejects(() => rt.send("关闭"));
    await assert.rejects(() => mgr.open(a));
  } finally {
    h.cleanup();
  }
});

it("refreshApiModel 回退到有效模型后回写 meta.model，空目录不清空原选择，旧 ID 回归不跳回", async () => {
  const h = createSessionHarness();
  let apiConfig = { baseUrl: "https://gateway.invalid", extraModels: "A, B" };
  let preferred = "A";
  const resolveModel = (id: string) => ({
    id: resolveApiDefault(id, apiConfig, preferred),
    baseUrl: apiConfig.baseUrl,
  });
  Reflect.set(globalThis, "__glossResolveModel", resolveModel);
  const stubs = new Map(h.stubs);
  stubs.set(
    "../runtime/llm",
    `
    export const clampThinking = (_, l) => l;
    export const completeText = (input, opts) => globalThis.__glossSessionHarness.runCompleteText(input, opts);
    export const getModel = (id) => globalThis.__glossResolveModel(id);
    `,
  );
  try {
    h.state.setSettings({ model: "A" });
    const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", stubs);
    const mgr = new SessionManager(() => null);
    const ref = { libraryID: 1, itemKey: "MODEL" };
    const created = await mgr.create(ref);
    const rt = await mgr.open(created.id);
    assert.equal(rt.snapshot().modelId, "A");
    assert.equal(rt.snapshot().meta.model, "A");

    // 移除旧模型 A 后，引擎、内存 meta 与持久化记录应同步回退到 B。
    apiConfig = { ...apiConfig, extraModels: "B" };
    preferred = "B";
    h.state.setSettings({ model: "B" });
    rt.settingsChanged();
    assert.equal(rt.snapshot().modelId, "B");
    assert.equal(rt.snapshot().meta.model, "B");
    assert.equal(h.state.sessions.get(created.id)?.model, "B");

    // 网关重新加入旧模型 A 时，会话不应跳回 A（包括重开后）。
    apiConfig = { ...apiConfig, extraModels: "B, A" };
    rt.settingsChanged();
    assert.equal(rt.snapshot().modelId, "B");
    assert.equal(rt.snapshot().meta.model, "B");
    await mgr.dispose();
    const reopened = new SessionManager(() => null);
    const reopenedRt = await reopened.open(created.id);
    assert.equal(reopenedRt.snapshot().modelId, "B");
    assert.equal(reopenedRt.snapshot().meta.model, "B");

    // 仅变更网关地址时，应同步引擎 baseUrl 而不改写模型 ID。
    apiConfig = { ...apiConfig, baseUrl: "https://gateway-2.invalid" };
    reopenedRt.settingsChanged();
    assert.equal(reopenedRt.agent.state.model.baseUrl, "https://gateway-2.invalid");
    assert.equal(reopenedRt.snapshot().meta.model, "B");

    // 目录临时为空时，运行时清空模型 ID 但保留 meta.model 不被抹掉。
    apiConfig = { ...apiConfig, extraModels: "" };
    reopenedRt.settingsChanged();
    assert.equal(reopenedRt.snapshot().modelId, "");
    assert.equal(reopenedRt.snapshot().meta.model, "B");
    assert.equal(h.state.sessions.get(created.id)?.model, "B");

    // 构造函数已提前回退（current.id === "B" 但 meta.model 仍为 "OLD"）时，settingsChanged 也应回写。
    apiConfig = { baseUrl: "https://gateway.invalid", extraModels: "B" };
    h.state.sessions.set("legacy", {
      id: "legacy",
      libraryID: 1,
      itemKey: "MODEL",
      paperTitle: "Paper MODEL",
      title: "旧会话",
      model: "OLD",
      created: 1,
      updated: 1,
      messageCount: 0,
    });
    const legacyRt = await reopened.open("legacy");
    assert.equal(legacyRt.snapshot().modelId, "B");
    assert.equal(legacyRt.snapshot().meta.model, "OLD");
    assert.equal(h.state.sessions.get("legacy")?.model, "OLD");
    legacyRt.settingsChanged();
    assert.equal(legacyRt.snapshot().meta.model, "B");
    assert.equal(h.state.sessions.get("legacy")?.model, "B");
    apiConfig = { ...apiConfig, extraModels: "B, OLD" };
    legacyRt.settingsChanged();
    assert.equal(legacyRt.snapshot().modelId, "B");
    assert.equal(legacyRt.snapshot().meta.model, "B");

    // 历史空字符串 meta.model 表示跟随全局默认，settingsChanged 不得将其固化为具体模型 ID。
    h.state.sessions.set("unpinned", {
      id: "unpinned",
      libraryID: 1,
      itemKey: "MODEL",
      paperTitle: "Paper MODEL",
      title: "未指定模型会话",
      model: "",
      created: 1,
      updated: 1,
      messageCount: 0,
    });
    const unpinnedRt = await reopened.open("unpinned");
    unpinnedRt.settingsChanged();
    assert.equal(unpinnedRt.snapshot().meta.model, "");
    assert.equal(h.state.sessions.get("unpinned")?.model, "");
    await reopened.dispose();
  } finally {
    Reflect.deleteProperty(globalThis, "__glossResolveModel");
    h.cleanup();
  }
});

it("SessionRuntime 向 buildSystemPrompt 传入真实写权限与按引擎区分的 localTools 状态", async () => {
  const h = createSessionHarness();
  try {
    h.state.setSettings({
      model: "deepseek-flash",
      turbo: false,
      writeTools: "create_highlight,unknown_tool",
    });
    h.state.localToolsEnabled = true;
    const { SessionManager } = await bundleAndImport("src/core/sessions/sessions.ts", h.stubs);
    const mgr = new SessionManager();
    const meta = await mgr.create({ libraryID: 1, itemKey: "P1" });
    const rt = await mgr.open(meta.id);

    assert.deepEqual(h.state.promptCalls.at(-1)?.caps, {
      turbo: false,
      writeTools: ["create_highlight"],
      localTools: true,
    });

    rt.setModel("codex:gpt-5");
    assert.deepEqual(h.state.promptCalls.at(-1)?.caps, {
      turbo: false,
      writeTools: ["create_highlight"],
      localTools: false,
    });

    h.state.setSettings({ turbo: true, writeTools: "" });
    rt.setModel("deepseek-flash");
    assert.deepEqual(h.state.promptCalls.at(-1)?.caps, {
      turbo: true,
      writeTools: [],
      localTools: true,
    });

    h.state.setSettings({ turbo: false, writeTools: "update_annotation_comment" });
    rt.settingsChanged();
    await rt.retry();
    assert.deepEqual(h.state.promptCalls.at(-1)?.caps, {
      turbo: false,
      writeTools: ["update_annotation_comment"],
      localTools: true,
    });
  } finally {
    h.cleanup();
  }
});
