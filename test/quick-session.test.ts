import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

const root = path.resolve(import.meta.dirname, "..");

interface PaperRefFixture {
  libraryID: number;
  itemKey: string;
}

interface SessionCreateOpts {
  activate?: boolean;
}

interface FakeItem {
  libraryID: number;
  parentKey: string;
  deleted?: boolean;
}

interface QuickSessionsStub {
  activeSessionId?: () => Promise<string>;
  create: (ref: PaperRefFixture, opts?: SessionCreateOpts) => Promise<{ id: string }>;
  open: (id: string) => Promise<{ send: (prompt: string) => Promise<number> }>;
  remove: (id: string) => Promise<void>;
}

interface QuickJobSnapshot {
  id?: number;
  kind?: "translate" | "agent" | "ask" | "image";
  status?: "input" | "running" | "done" | "aborted" | "error";
  output?: string;
  sessionId?: string;
  savedAnnotationKey?: string;
  annotationKey?: string;
}

interface QuickActionFixture {
  id: string;
  label: string;
  mode: "agent" | "translate" | "ask";
  prompt: string;
}

interface QuickSelectionFixture {
  text: string;
  pageLabel: string;
}

interface QuickImageFixture {
  pageIndex: number;
  pageLabel: string;
  rect: [number, number, number, number];
  data: string;
  mimeType: string;
}

interface QuickServiceFixture {
  readonly changes: { on: (fn: (job: QuickJobSnapshot | null) => void) => () => void };
  readonly job: QuickJobSnapshot | null;
  start: (
    action: QuickActionFixture,
    attId: number,
    sel: QuickSelectionFixture,
  ) => Promise<QuickJobSnapshot | null>;
  startImage: (attId: number, img: QuickImageFixture, annotationKey?: string) => void;
  submitAsk: (prompt: string) => Promise<void>;
  retranslate: (id: number, language: string) => void;
  stopTranslation: () => void;
  saveAsAnnotation: (markdown: string) => Promise<string>;
  cancel: () => void;
}

interface QuickServiceModule {
  QuickService: new (sessions: QuickSessionsStub) => QuickServiceFixture;
}

interface SessionMetaFixture {
  id: string;
  messageCount: number;
}

interface SessionManagerFixture {
  create: (ref: PaperRefFixture, opts?: SessionCreateOpts) => Promise<SessionMetaFixture>;
  activeSessionId: (ref: PaperRefFixture, create?: boolean) => Promise<string | null>;
  list: (ref: PaperRefFixture) => Promise<SessionMetaFixture[]>;
}

interface SessionManagerModule {
  SessionManager: new () => SessionManagerFixture;
}

function setGlobalZotero(value: unknown): () => void {
  const existed = Object.hasOwn(globalThis, "Zotero");
  const prev: unknown = Reflect.get(globalThis, "Zotero");
  Reflect.set(globalThis, "Zotero", value);
  return () => {
    if (existed) Reflect.set(globalThis, "Zotero", prev);
    else Reflect.deleteProperty(globalThis, "Zotero");
  };
}

/** 通过 esbuild 内存打包真实模块，仅 stub 宿主/外部依赖以便在 Node 中验证核心生命周期。 */
async function loadQuickService(): Promise<QuickServiceModule> {
  const stubs = new Map<string, string>([
    [
      "../platform/config",
      `export const getSettings = () => ({ targetLanguage: "简体中文", quickModel: "m", annotationTag: "AI" });`,
    ],
    ["../platform/ui/save-file", `export const saveReadingFile = async () => {};`],
    [
      "../runtime/llm",
      `export const streamText = async (req, opts, onEvent) =>
        globalThis.__testQuickStream
          ? globalThis.__testQuickStream(req, opts, onEvent)
          : "translated";`,
    ],
    [
      "../pdf/paper",
      `export const refFromItem = (att) => att ? { libraryID: att.libraryID, itemKey: att.parentKey } : null;`,
    ],
    [
      "../annotation/annotate",
      `
      export const appendPaperAnnotationComment = async (att, key, md) =>
        globalThis.__testAnnotateCalls?.append
          ? globalThis.__testAnnotateCalls.append(att, key, md)
          : true;
      export const saveImageAnnotation = async (att, img, md) => {
        globalThis.__testAnnotateCalls?.saveImage?.(att, img, md);
        return "IMG1";
      };
      export const saveSelectionAsHighlight = async () => "HL1";
      `,
    ],
    [
      "../pdf/vision",
      `export const toImageContent = (img) => ({ type: "image", data: img.data, mimeType: img.mimeType });`,
    ],
  ]);

  const res = await esbuild.build({
    entryPoints: [path.join(root, "src/core/selection/quick.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-quick-deps",
        setup(build) {
          build.onResolve({ filter: /^\.\.\// }, (args) => {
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

async function loadSessionManager(): Promise<SessionManagerModule> {
  const stubs = new Map<string, string>([
    [
      "@earendil-works/pi-agent-core",
      `export class Agent { constructor() { this.state = { messages: [], isStreaming: false }; } subscribe() { return () => {}; } abort() {} }`,
    ],
    [
      "./engine",
      `export class CliAgentEngine { constructor() { this.state = { messages: [], isStreaming: false }; } subscribe() { return () => {}; } abort() {} }`,
    ],
    [
      "../runtime/agents/engine-types",
      `export const extractEngineSnapshot = () => ({}); export const filterVisibleMessages = (m) => m;`,
    ],
    [
      "../platform/config",
      `export const getSettings = () => ({ model: "test-model", thinkingLevel: "low" });`,
    ],
    [
      "../runtime/llm",
      `export const clampThinking = (_, l) => l; export const completeText = async () => "{}"; export const getModel = (id) => ({ id });`,
    ],
    [
      "../llm",
      `export const clampThinking = (_, l) => l; export const isCliModel = () => false; export const streamFn = async () => {};`,
    ],
    [
      "../pdf/paper",
      `export const getItem = () => ({ key: "P1" }); export const paperKey = (r) => r.libraryID + "/" + r.itemKey; export const paperTitle = () => "Paper 1";`,
    ],
    ["../prompts", `export const buildSystemPrompt = () => "";`],
    ["../integrations", `export const buildTools = () => []; export const localTools = () => [];`],
    [
      "../pdf/vision",
      `export const NO_VISION_MODEL_ERROR = "no vision"; export const visionModelId = () => "v";`,
    ],
    ["../../pdf/vision", `export const modelSupportsImages = () => true;`],
    [
      "./store",
      `
      const kv = new Map();
      let seq = 0;
      const sessions = [];
      export const newSessionID = () => "s_new_" + (++seq);
      export const createSession = async (meta) => {
        const created = { ...meta, created: 1, updated: 1, messageCount: 0 };
        sessions.unshift(created);
        return created;
      };
      export const getActiveSessionId = async (pk) => kv.get("active:" + pk) ?? null;
      export const setActiveSessionId = async (pk, id) => { kv.set("active:" + pk, id); };
      export const isTitleLocked = async (id) => kv.has("titleLocked:" + id);
      export const renameSession = async (id, title) => { kv.set("titleLocked:" + id, "1"); };
      export const applyAutoTitle = async (id, title) => { kv.set("titleLocked:" + id, "auto"); };
      export const getSession = async (id) => sessions.find((s) => s.id === id) ?? { id, libraryID: 1, itemKey: "PAPER1" };
      export const listSessionsForPaper = async (lib, key) => sessions.filter((s) => s.libraryID === lib && s.itemKey === key);
      export const loadMessages = async () => [];
      export const saveMessages = async () => {};
      export const updateSession = async () => {};
      export const deleteSession = async () => {};
      `,
    ],
  ]);

  const res = await esbuild.build({
    entryPoints: [path.join(root, "src/core/sessions/sessions.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-session-deps",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) => {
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

test("划词 agent 动作新建独立后台会话，追问复用，二次触发再次新建", async () => {
  const restoreZotero = setGlobalZotero({
    Items: { get: (id: number) => (id === 10 ? { libraryID: 1, parentKey: "PAPER1" } : null) },
  });
  try {
    const { QuickService } = await loadQuickService();
    let seq = 0;
    const created: Array<{
      ref: PaperRefFixture;
      opts: SessionCreateOpts | undefined;
      id: string;
    }> = [];
    const opened: string[] = [];
    const sent: Array<{ id: string; prompt: string }> = [];
    const removed: string[] = [];
    let activeSessionCalls = 0;

    const sessions: QuickSessionsStub = {
      async activeSessionId() {
        activeSessionCalls++;
        return "panel_active";
      },
      async create(ref: PaperRefFixture, opts?: SessionCreateOpts) {
        const id = `quick_${++seq}`;
        created.push({ ref, opts, id });
        return { id };
      },
      async open(id: string) {
        opened.push(id);
        return {
          async send(prompt: string) {
            sent.push({ id, prompt });
            return 0;
          },
        };
      },
      async remove(id: string) {
        removed.push(id);
      },
    };

    const quick = new QuickService(sessions);
    const action = { id: "explain", label: "解释", mode: "agent" as const, prompt: "解释：{text}" };
    const sel = { text: "attention is all you need", pageLabel: "1" };

    // 1. 首次触发：新建独立会话且不激活为面板当前会话
    const job1 = await quick.start(action, 10, sel);
    assert.ok(job1);
    assert.equal(activeSessionCalls, 0);
    assert.equal(created.length, 1);
    assert.ok(created[0] !== undefined);
    assert.deepEqual(created[0].opts, { activate: false });
    assert.equal(quick.job?.sessionId, "quick_1");
    assert.equal(sent.length, 1);
    assert.ok(sent[0] !== undefined);
    assert.equal(sent[0].id, "quick_1");

    // 2. 同一浮卡追问：复用原独立会话，不新建
    await quick.submitAsk("再举个例子");
    assert.equal(created.length, 1);
    assert.equal(sent.length, 2);
    assert.ok(sent[1] !== undefined);
    assert.equal(sent[1].id, "quick_1");
    assert.equal(sent[1].prompt, "再举个例子");

    // 3. 再次触发划词动作：创建新的独立会话，不污染前一个
    await quick.start(action, 10, { text: "layer norm", pageLabel: "2" });
    assert.equal(created.length, 2);
    assert.ok(created[1] !== undefined);
    assert.deepEqual(created[1].opts, { activate: false });
    assert.equal(quick.job?.sessionId, "quick_2");
    assert.equal(sent.length, 3);
    assert.ok(sent[2] !== undefined);
    assert.equal(sent[2].id, "quick_2");
    assert.deepEqual(removed, []);
  } finally {
    restoreZotero();
  }
});

test("划词建会话期间关闭浮卡时清理空会话，不继续打开或发送", async () => {
  const restoreZotero = setGlobalZotero({
    Items: { get: (id: number) => (id === 10 ? { libraryID: 1, parentKey: "PAPER1" } : null) },
  });
  try {
    const { QuickService } = await loadQuickService();
    let resolveCreate!: (meta: { id: string }) => void;
    let openCalls = 0;
    const removed: string[] = [];

    const sessions: QuickSessionsStub = {
      create() {
        return new Promise<{ id: string }>((resolve) => {
          resolveCreate = resolve;
        });
      },
      async open() {
        openCalls++;
        return { send: async () => 0 };
      },
      async remove(id: string) {
        removed.push(id);
      },
    };

    const quick = new QuickService(sessions);
    const pending = quick.start(
      { id: "explain", label: "解释", mode: "agent", prompt: "{text}" },
      10,
      { text: "canceled passage", pageLabel: "3" },
    );
    quick.cancel();
    resolveCreate({ id: "quick_orphan" });
    await pending;

    assert.deepEqual(removed, ["quick_orphan"]);
    assert.equal(openCalls, 0);
    assert.equal(quick.job, null);
  } finally {
    restoreZotero();
  }
});

test("SessionManager.create 在 activate: false 时不覆盖活跃会话指针", async () => {
  const { SessionManager } = await loadSessionManager();
  const mgr = new SessionManager();
  const ref = { libraryID: 1, itemKey: "PAPER1" };

  // 先用默认方式创建并激活会话
  const first = await mgr.create(ref);
  assert.equal(first.id, "s_new_1");
  assert.equal(await mgr.activeSessionId(ref, false), "s_new_1");

  // 重复默认新建：复用已有空会话 first，不创建第 2 个
  const reused = await mgr.create(ref);
  assert.equal(reused.id, "s_new_1");
  assert.equal(await mgr.activeSessionId(ref, false), "s_new_1");
  assert.equal((await mgr.list(ref)).length, 1);

  // 后台新建独立会话（不覆盖活跃指针）
  const second = await mgr.create(ref, { activate: false });
  assert.equal(second.id, "s_new_2");
  assert.equal(await mgr.activeSessionId(ref, false), "s_new_1");

  // 将所有已有会话标记为非空后，默认新建允许产生新的空会话
  for (const s of await mgr.list(ref)) s.messageCount = 2;
  const third = await mgr.create(ref);
  assert.equal(third.id, "s_new_3");
  assert.equal(await mgr.activeSessionId(ref, false), "s_new_3");
});

test("QuickService.saveAsAnnotation 在附件缺失或已删除时抛出明确错误", async () => {
  const items = new Map<number, FakeItem>([
    [10, { libraryID: 1, parentKey: "PAPER1", deleted: false }],
  ]);
  const restoreZotero = setGlobalZotero({
    Items: { get: (id: number) => items.get(id) ?? null },
  });
  try {
    const { QuickService } = await loadQuickService();
    const sessions: QuickSessionsStub = {
      create: async () => ({ id: "q1" }),
      open: async () => ({ send: async () => 0 }),
      remove: async () => {},
    };
    const quick = new QuickService(sessions);
    quick.startImage(
      10,
      { pageIndex: 0, pageLabel: "1", rect: [0, 0, 10, 10], data: "", mimeType: "image/png" },
      "ANN1",
    );

    // 附件被移入垃圾桶
    items.set(10, { libraryID: 1, parentKey: "PAPER1", deleted: true });
    await assert.rejects(() => quick.saveAsAnnotation("笔记内容"), /附件不存在或已被删除/);

    // 附件已被彻底移除
    items.delete(10);
    await assert.rejects(() => quick.saveAsAnnotation("笔记内容"), /附件不存在或已被删除/);
  } finally {
    restoreZotero();
  }
});

test("QuickService.saveAsAnnotation 图片批注经 appendPaperAnnotationComment 追加并在缺失时回退新建", async () => {
  const g = globalThis as Record<string, unknown>;
  const prevZotero = g["Zotero"];
  const prevCalls = g["__testAnnotateCalls"];
  const att = { id: 10, libraryID: 1, parentKey: "PAPER1", deleted: false };
  g["Zotero"] = {
    Items: { get: (id: number) => (id === 10 ? att : null) },
  };
  const appended: Array<{ key: string; md: string }> = [];
  const created: Array<{ md: string }> = [];
  let appendResult = true;
  g["__testAnnotateCalls"] = {
    append: async (_att: unknown, key: string, md: string) => {
      appended.push({ key, md });
      return appendResult;
    },
    saveImage: (_att: unknown, _img: unknown, md: string) => {
      created.push({ md });
    },
  };
  try {
    const { QuickService } = await loadQuickService();
    const sessions: QuickSessionsStub = {
      create: async () => ({ id: "q1" }),
      open: async () => ({ send: async () => 0 }),
      remove: async () => {},
    };
    const quick = new QuickService(sessions);
    const img: QuickImageFixture = {
      pageIndex: 0,
      pageLabel: "1",
      rect: [0, 0, 10, 10],
      data: "",
      mimeType: "image/png",
    };

    // 目标批注存在：直接追加并保留原 annotationKey，不新建图片批注。
    quick.startImage(10, img, "ANN1");
    assert.equal(await quick.saveAsAnnotation("**图解**"), "ANN1");
    assert.deepEqual(appended, [{ key: "ANN1", md: "**图解**" }]);
    assert.deepEqual(created, []);
    assert.equal(quick.job?.savedAnnotationKey, "ANN1");
    assert.equal(quick.job?.annotationKey, "ANN1");

    // 目标批注已不存在：返回 false 时回退到 saveImageAnnotation 并更新 annotationKey。
    appendResult = false;
    quick.startImage(10, img, "ANN_GONE");
    assert.equal(await quick.saveAsAnnotation("**新建**"), "IMG1");
    assert.deepEqual(appended, [
      { key: "ANN1", md: "**图解**" },
      { key: "ANN_GONE", md: "**新建**" },
    ]);
    assert.deepEqual(created, [{ md: "**新建**" }]);
    assert.equal(quick.job?.savedAnnotationKey, "IMG1");
    assert.equal(quick.job?.annotationKey, "IMG1");
  } finally {
    g["Zotero"] = prevZotero;
    g["__testAnnotateCalls"] = prevCalls;
  }
});

test("QuickService.stopTranslation 中止进行中的翻译流且不关闭浮卡，状态落回 aborted", async () => {
  const g = globalThis as Record<string, unknown>;
  const prevStream = g["__testQuickStream"];
  const restoreZotero = setGlobalZotero({
    Items: { get: (id: number) => (id === 10 ? { libraryID: 1, parentKey: "PAPER1" } : null) },
  });
  let capturedSignal: AbortSignal | undefined;
  let capturedOnEvent: ((ev: { type: "text"; text: string }) => void) | undefined;
  let resolveStream!: (text: string) => void;
  g["__testQuickStream"] = (
    _req: unknown,
    opts: { signal?: AbortSignal },
    onEvent: (ev: { type: "text"; text: string }) => void,
  ) => {
    capturedSignal = opts.signal;
    capturedOnEvent = onEvent;
    onEvent({ type: "text", text: "部分译文" });
    return new Promise<string>((resolve) => {
      resolveStream = resolve;
    });
  };
  try {
    const { QuickService } = await loadQuickService();
    const sessions: QuickSessionsStub = {
      create: async () => ({ id: "q1" }),
      open: async () => ({ send: async () => 0 }),
      remove: async () => {},
    };
    const quick = new QuickService(sessions);
    const emitted: Array<QuickJobSnapshot | null> = [];
    quick.changes.on((j) => emitted.push(j));

    const job = await quick.start(
      { id: "translate", label: "翻译", mode: "translate", prompt: "" },
      10,
      { text: "hello world", pageLabel: "1" },
    );
    assert.ok(job);
    assert.equal(quick.job?.status, "running");
    assert.equal(quick.job?.output, "部分译文");
    assert.equal(capturedSignal?.aborted, false);

    quick.stopTranslation();
    assert.equal(capturedSignal?.aborted, true);
    assert.equal(quick.job?.status, "aborted");
    assert.equal(emitted.includes(null), false);

    // 迟到的流回调与完成结果不得覆盖 aborted 状态或已停驻的译文
    capturedOnEvent?.({ type: "text", text: "迟到片段" });
    resolveStream("完整译文");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(quick.job?.status, "aborted");
    assert.equal(quick.job?.output, "部分译文");

    // 迟到的 reject 不得覆盖 aborted 状态或写入 error
    let rejectStream!: (err: Error) => void;
    let capturedRejectSignal: AbortSignal | undefined;
    g["__testQuickStream"] = (
      _req: unknown,
      opts: { signal?: AbortSignal },
      onEvent: (ev: { type: "text"; text: string }) => void,
    ) => {
      capturedRejectSignal = opts.signal;
      onEvent({ type: "text", text: "部分译文2" });
      return new Promise<string>((_resolve, reject) => {
        rejectStream = reject;
      });
    };
    assert.ok(job.id !== undefined);
    quick.retranslate(job.id, "English");
    assert.equal(quick.job?.status, "running");
    assert.equal(quick.job?.output, "部分译文2");
    quick.stopTranslation();
    assert.equal(capturedRejectSignal?.aborted, true);
    assert.equal(quick.job?.status, "aborted");
    rejectStream(new Error("迟到的网络错误"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(quick.job?.status, "aborted");
    assert.equal(quick.job?.output, "部分译文2");
    assert.equal((quick.job as { error?: string } | null)?.error, undefined);

    // 再次调用为安全空操作，不发出 null
    const countBefore = emitted.length;
    quick.stopTranslation();
    assert.equal(emitted.length, countBefore);
    assert.equal(emitted.includes(null), false);

    // 可通过 retranslate 重新发起翻译，且非翻译任务调用 stopTranslation 不产生影响
    g["__testQuickStream"] = async () => "重新翻译完成";
    const retryId = quick.job?.id;
    assert.ok(retryId !== undefined);
    quick.retranslate(retryId, "简体中文");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(quick.job?.status, "done");
    assert.equal(quick.job?.output, "重新翻译完成");

    const agentJob = await quick.start(
      { id: "explain", label: "解释", mode: "agent", prompt: "{text}" },
      10,
      { text: "agent text", pageLabel: "2" },
    );
    assert.ok(agentJob);
    const agentStatus = quick.job?.status;
    quick.stopTranslation();
    assert.equal(quick.job?.status, agentStatus);
  } finally {
    g["__testQuickStream"] = prevStream;
    restoreZotero();
  }
});

interface QuickVNode {
  type: unknown;
  props?: Record<string, unknown>;
}

function collectVNodeText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  if (Array.isArray(node)) return node.map(collectVNodeText).join("");
  const v = node as QuickVNode;
  return collectVNodeText(v.props?.["children"]);
}

function findVNodesByName(node: unknown, name: string, out: QuickVNode[] = []): QuickVNode[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) findVNodesByName(child, name, out);
    return out;
  }
  const v = node as QuickVNode;
  if (typeof v.type === "function" && v.type.name === name) out.push(v);
  findVNodesByName(v.props?.["children"], name, out);
  return out;
}

test("QuickApp 翻译运行态渲染停止按钮，Composer.onStop 读取最新 job 且 aborted 重置 followUp", async () => {
  interface UiQuickJob {
    id: number;
    kind: "translate" | "agent" | "ask" | "image";
    label: string;
    selection: { text: string; position: null; pageLabel: string };
    attachmentID: number;
    paper: PaperRefFixture;
    status: "input" | "running" | "done" | "aborted" | "error";
    output: string;
    language?: string;
    sessionId?: string;
  }

  const calls = { stop: 0, cancel: 0, abort: 0 };
  let jobListener: ((job: UiQuickJob | null) => void) | null = null;
  let currentJob: UiQuickJob | null = {
    id: 1,
    kind: "translate",
    label: "翻译",
    selection: { text: "hello", position: null, pageLabel: "1" },
    attachmentID: 10,
    paper: { libraryID: 1, itemKey: "PAPER1" },
    status: "done",
    output: "你好",
  };

  const hooksKey = "__glossQuickUiHooks";
  const apiKey = "__glossQuickUiApi";
  const prevHooksHad = Object.hasOwn(globalThis, hooksKey);
  const prevHooks: unknown = Reflect.get(globalThis, hooksKey);
  const prevApiHad = Object.hasOwn(globalThis, apiKey);
  const prevApi: unknown = Reflect.get(globalThis, apiKey);

  Reflect.set(globalThis, apiKey, {
    quick: {
      get job() {
        return currentJob;
      },
      changes: {
        on(fn: (job: UiQuickJob | null) => void) {
          jobListener = fn;
          return () => {
            if (jobListener === fn) jobListener = null;
          };
        },
      },
      stopTranslation() {
        calls.stop++;
      },
      cancel() {
        calls.cancel++;
      },
      retranslate() {},
      copyText: () => true,
      submitAsk: async () => {},
      saveAsAnnotation: async () => "ANN",
      saveImage: async () => {},
      runImage: async () => {},
    },
    imageActions: () => [],
    runtime: {
      abort() {
        calls.abort++;
      },
      retry: async () => {},
    },
  });

  const stubs = new Map<string, string>([
    [
      "preact/jsx-runtime",
      `export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = Symbol("Fragment");`,
    ],
    [
      "preact/hooks",
      `
      const stateSlots = [];
      const refSlots = [];
      const memoSlots = [];
      const effectSlots = [];
      let stateIdx = 0;
      let refIdx = 0;
      let memoIdx = 0;
      let effectIdx = 0;
      let pendingEffects = [];
      globalThis.__glossQuickUiHooks = {
        begin() {
          stateIdx = 0;
          refIdx = 0;
          memoIdx = 0;
          effectIdx = 0;
          pendingEffects = [];
        },
        flush() {
          const list = pendingEffects;
          pendingEffects = [];
          for (const run of list) run();
        },
      };
      export function useState(init) {
        const i = stateIdx++;
        if (!(i in stateSlots)) stateSlots[i] = typeof init === "function" ? init() : init;
        const setState = (next) => {
          stateSlots[i] = typeof next === "function" ? next(stateSlots[i]) : next;
        };
        return [stateSlots[i], setState];
      }
      export function useRef(init) {
        const i = refIdx++;
        if (!(i in refSlots)) refSlots[i] = { current: init };
        return refSlots[i];
      }
      export function useMemo(fn, deps) {
        const i = memoIdx++;
        const prev = memoSlots[i];
        const same = prev && deps && prev.deps &&
          deps.length === prev.deps.length &&
          deps.every((d, k) => Object.is(d, prev.deps[k]));
        if (same) return prev.value;
        const value = fn();
        memoSlots[i] = { deps, value };
        return value;
      }
      export function useEffect(fn, deps) {
        const i = effectIdx++;
        const prev = effectSlots[i];
        const same = prev && deps && prev.deps &&
          deps.length === prev.deps.length &&
          deps.every((d, k) => Object.is(d, prev.deps[k]));
        if (same) return;
        pendingEffects.push(() => {
          if (prev?.cleanup) prev.cleanup();
          const cleanup = fn();
          effectSlots[i] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
        });
      }
      `,
    ],
    [
      "./api",
      `export const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x))); export const getApi = () => globalThis.__glossQuickUiApi; export const subscribe = (e, fn) => e.on(fn);`,
    ],
    [
      "./components",
      `
      export const ActivityBar = () => null;
      export const AutoScroll = ({ children }) => ({ type: "AutoScroll", props: { children } });
      export const Composer = () => null;
      export const MessageList = () => null;
      export const Thumb = () => null;
      export const textOf = () => "";
      `,
    ],
    ["./markdown", `export const Markdown = () => null;`],
    [
      "./session-hooks",
      `
      export const useBindLinkHandler = () => {};
      export const useSession = () => ({
        snap: null,
        runtime: globalThis.__glossQuickUiApi.runtime,
        restoreRef: { current: null },
        undo: async () => {},
      });
      `,
    ],
    [
      "./ui",
      `
      export const Button = () => null;
      export const Chip = () => null;
      export const Dropdown = () => null;
      export const Notice = () => null;
      export const Toast = () => null;
      export const useNotice = () => ({ notice: null, error() {}, clear() {} });
      `,
    ],
  ]);

  try {
    const mod = (await bundleAndImport("src/web/quick.tsx", stubs, {
      jsx: true,
      fresh: true,
    })) as { QuickApp: () => QuickVNode | null };
    const hooks = Reflect.get(globalThis, hooksKey) as {
      begin: () => void;
      flush: () => void;
    };
    const render = (): QuickVNode | null => {
      hooks.begin();
      const tree = mod.QuickApp();
      hooks.flush();
      return tree;
    };
    const pushJob = (next: UiQuickJob) => {
      currentJob = next;
      jobListener?.(next);
      return render();
    };

    // 1. 翻译完成态打开「追问」，挂载 Composer
    let tree = render();
    assert.equal(findVNodesByName(tree, "Composer").length, 0);
    const followUpChip = findVNodesByName(tree, "Chip").find(
      (n) => collectVNodeText(n.props?.["children"]) === "追问",
    );
    assert.ok(followUpChip && typeof followUpChip.props?.["onClick"] === "function");
    (followUpChip.props["onClick"] as () => void)();
    tree = render();
    assert.equal(findVNodesByName(tree, "Composer").length, 1);

    // 2. 同一 job.id 处于翻译 running（followUp 打开瞬态）：
    //    渲染「停止」按钮且触发 stopTranslation() 不调 cancel()；Composer.onStop 同样调 stopTranslation()
    const runningJob: UiQuickJob = {
      ...currentJob,
      status: "running",
      output: "部分译文",
    };
    tree = pushJob(runningJob);
    const stopBtn = findVNodesByName(tree, "Button").find(
      (n) => collectVNodeText(n.props?.["children"]) === "停止",
    );
    assert.ok(stopBtn && typeof stopBtn.props?.["onClick"] === "function");
    (stopBtn.props["onClick"] as () => void)();
    assert.equal(calls.stop, 1);
    assert.equal(calls.cancel, 0);
    assert.equal(calls.abort, 0);

    const transientComposer = findVNodesByName(tree, "Composer")[0];
    assert.ok(transientComposer && typeof transientComposer.props?.["onStop"] === "function");
    const capturedOnStop = transientComposer.props["onStop"] as () => void;
    capturedOnStop();
    assert.equal(calls.stop, 2);
    assert.equal(calls.cancel, 0);
    assert.equal(calls.abort, 0);

    // 3. 翻译落回 aborted 时隐藏 Composer，并重置 followUp（回到 done 也不会重新显示）
    tree = pushJob({ ...runningJob, status: "aborted" });
    assert.equal(findVNodesByName(tree, "Composer").length, 0);
    tree = pushJob({ ...runningJob, status: "done", output: "完整译文" });
    assert.equal(findVNodesByName(tree, "Composer").length, 0);

    // 4. 切换到非翻译任务：验证此前捕获的旧 onStop 闭包读取 jobRef.current，调用 runtime.abort() 而非 stopTranslation()/cancel()
    tree = pushJob({ ...runningJob, id: 2, kind: "agent", status: "running", sessionId: "s1" });
    const agentComposer = findVNodesByName(tree, "Composer")[0];
    assert.ok(agentComposer && typeof agentComposer.props?.["onStop"] === "function");
    capturedOnStop();
    assert.equal(calls.stop, 2);
    assert.equal(calls.cancel, 0);
    assert.equal(calls.abort, 1);
    (agentComposer.props["onStop"] as () => void)();
    assert.equal(calls.stop, 2);
    assert.equal(calls.cancel, 0);
    assert.equal(calls.abort, 2);

    // 5. 翻译非运行态（done）下 Composer.onStop 调 runtime.abort()，不调 stopTranslation()/cancel()
    tree = pushJob({ ...runningJob, id: 3, kind: "translate", status: "done", output: "译文" });
    const doneFollowUpChip = findVNodesByName(tree, "Chip").find(
      (n) => collectVNodeText(n.props?.["children"]) === "追问",
    );
    assert.ok(doneFollowUpChip && typeof doneFollowUpChip.props?.["onClick"] === "function");
    (doneFollowUpChip.props["onClick"] as () => void)();
    tree = render();
    const doneComposer = findVNodesByName(tree, "Composer")[0];
    assert.ok(doneComposer && typeof doneComposer.props?.["onStop"] === "function");
    (doneComposer.props["onStop"] as () => void)();
    assert.equal(calls.stop, 2);
    assert.equal(calls.cancel, 0);
    assert.equal(calls.abort, 3);
  } finally {
    if (prevHooksHad) Reflect.set(globalThis, hooksKey, prevHooks);
    else Reflect.deleteProperty(globalThis, hooksKey);
    if (prevApiHad) Reflect.set(globalThis, apiKey, prevApi);
    else Reflect.deleteProperty(globalThis, apiKey);
  }
});
