import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";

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
  sessionId?: string;
  savedAnnotationKey?: string;
  annotationKey?: string;
}

interface QuickActionFixture {
  id: string;
  label: string;
  mode: "agent";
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
  readonly job: QuickJobSnapshot | null;
  start: (
    action: QuickActionFixture,
    attId: number,
    sel: QuickSelectionFixture,
  ) => Promise<QuickJobSnapshot | null>;
  startImage: (attId: number, img: QuickImageFixture, annotationKey?: string) => void;
  submitAsk: (prompt: string) => Promise<void>;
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
    ["../runtime/llm", `export const streamText = async () => "translated";`],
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
      `export const getItem = () => ({ key: "P1" }); export const paperKey = (r) => r.libraryID + ":" + r.itemKey; export const paperTitle = () => "Paper 1";`,
    ],
    ["../prompts", `export const buildSystemPrompt = () => "";`],
    ["../integrations", `export const buildTools = () => []; export const localTools = () => [];`],
    ["../pdf/vision", `export const visionModelId = () => "v";`],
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
