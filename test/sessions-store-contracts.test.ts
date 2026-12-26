import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

test("store 显式校验 db 已打开，且原子事务更新结论与标题锁定状态", async () => {
  const store = await bundleAndImport("src/core/store.ts", new Map());
  await assert.rejects(() => store.getSession("s1"), /not open/i);
  await assert.rejects(() => store.getActiveSessionId("1:P1"), /not open/i);
  await assert.rejects(() => store.saveSessionConclusion("s1", "c", "agent"), /not open/i);

  const ops: string[] = [];
  const kv = new Map<string, string>();
  const sessions = new Map<string, { title: string; conclusion: string; updated: number }>();
  sessions.set("s1", { title: "旧标题", conclusion: "", updated: 0 });
  let txDepth = 0;

  const prevZotero = (globalThis as any).Zotero;
  (globalThis as any).Zotero = {
    locked: false,
    addShutdownListener() {},
    logError() {},
    DBConnection: class {
      async queryAsync(sql: string, params: any[] = []) {
        ops.push(`tx=${txDepth}:${sql.replace(/\s+/g, " ").trim()}`);
        if (sql.startsWith("INSERT OR REPLACE INTO kv")) {
          kv.set(params[0], params[1]);
        } else if (sql.startsWith("DELETE FROM kv WHERE key = ?")) {
          kv.delete(params[0]);
        } else if (sql.startsWith("UPDATE sessions SET conclusion = ?")) {
          const row = sessions.get(params[2]);
          if (row) {
            row.conclusion = params[0];
            row.updated = params[1];
          }
        } else if (sql.startsWith("UPDATE sessions SET title = ?, conclusion = ?")) {
          const row = sessions.get(params[3]);
          if (row) {
            row.title = params[0];
            row.conclusion = params[1];
            row.updated = params[2];
          }
        } else if (sql.startsWith("UPDATE sessions SET title = ?, updated = ?")) {
          const row = sessions.get(params[2]);
          if (row) {
            row.title = params[0];
            row.updated = params[1];
          }
        }
        return [];
      }
      async valueQueryAsync(sql: string, params: any[] = []) {
        if (sql.includes("FROM kv")) return kv.get(params[0]);
        return undefined;
      }
      async executeTransaction(fn: () => Promise<void>) {
        txDepth++;
        try {
          await fn();
        } finally {
          txDepth--;
        }
      }
      async closeDatabase() {}
    },
  };

  try {
    await store.openStore();

    await store.setActiveSessionId("1:P1", "s1");
    assert.equal(await store.getActiveSessionId("1:P1"), "s1");

    await store.saveSessionConclusion("s1", "Agent 结论", "agent");
    assert.equal(sessions.get("s1")?.conclusion, "Agent 结论");
    assert.equal(await store.getConclusionSource("s1"), "agent");
    assert.ok(ops.some((o) => o.startsWith("tx=1:UPDATE sessions SET conclusion = ?")));
    assert.ok(ops.some((o) => o.startsWith("tx=1:INSERT OR REPLACE INTO kv")));

    await store.saveSessionConclusion("s1", "", null);
    assert.equal(sessions.get("s1")?.conclusion, "");
    assert.equal(await store.getConclusionSource("s1"), null);

    await store.applyAutoConclusion("s1", { title: "自动标题", conclusion: "自动结论" });
    assert.equal(sessions.get("s1")?.title, "自动标题");
    assert.equal(sessions.get("s1")?.conclusion, "自动结论");
    assert.equal(await store.isTitleLocked("s1"), true);
    assert.equal(await store.getConclusionSource("s1"), "auto");

    await store.renameSession("s1", "手动标题");
    assert.equal(sessions.get("s1")?.title, "手动标题");
    assert.equal(await store.isTitleLocked("s1"), true);

    await store.setCliState("s1", '{"pid":1}');
    assert.equal(await store.getCliState("s1"), '{"pid":1}');
    await store.setCliState("s1", null);
    assert.equal(await store.getCliState("s1"), null);
  } finally {
    await store.closeStore();
    (globalThis as any).Zotero = prevZotero;
  }
});

test("annotate.saveSelectionAsHighlight 与 saveImageAnnotation 内置 markdownToComment", async () => {
  const saved: any[] = [];
  const prevZotero = (globalThis as any).Zotero;
  (globalThis as any).Zotero = {
    DataObjectUtilities: { generateKey: () => "ANNKEY1" },
    Annotations: {
      saveFromJSON: async (_att: any, json: any) => {
        saved.push(json);
      },
    },
  };
  try {
    const annotate = await bundleAndImport(
      "src/core/annotate.ts",
      new Map([
        [
          "./config",
          `export const getSettings = () => ({ annotationColor: "#a28ae5", annotationTag: "AI", readingColors: {} });`,
        ],
        [
          "./paper",
          `export const getMainAttachment = async () => null; export const resolveAnnotation = () => null;`,
        ],
        [
          "./reader-utils",
          `export const ensureReader = async () => null; export const getPageCount = async () => 0; export const getPageData = async () => ({ chars: [], viewBox: [0,0,100,100] }); export const getPageLabel = async () => "1"; export const getCurrentPageIndex = () => 0;`,
        ],
        [
          "./text",
          `export const buildCharIndex = () => null; export const findQuote = () => null; export const getRangeRects = () => []; export const pageOrder = () => [];`,
        ],
      ]),
    );

    await annotate.saveSelectionAsHighlight(
      { id: 1 },
      { text: "quoted", position: { pageIndex: 0, rects: [[0, 0, 10, 10]] }, pageLabel: "1" },
      "**重点** 内容",
    );
    await annotate.saveImageAnnotation(
      { id: 1 },
      { pageIndex: 0, pageLabel: "1", rect: [1, 2, 10, 20], pageView: [0, 0, 100, 200] },
      "**图注** 内容",
    );

    assert.equal(saved.length, 2);
    assert.equal(saved[0].type, "highlight");
    assert.equal(saved[0].comment, "<b>重点</b> 内容");
    assert.equal(saved[1].type, "image");
    assert.equal(saved[1].comment, "<b>图注</b> 内容");
  } finally {
    (globalThis as any).Zotero = prevZotero;
  }
});

test("SessionRuntime.send 使用注入的 getContext 而非直接依赖全局 Zotero.Gloss.context", async () => {
  const stubs = new Map<string, string>([
    [
      "@earendil-works/pi-agent-core",
      `export class Agent { constructor() { this.state = { model: { id: "m" }, thinkingLevel: "low", messages: [], isStreaming: false }; } subscribe() { return () => {}; } abort() {} async prompt() {} followUp() {} }`,
    ],
    [
      "./engine",
      `export class CliAgentEngine { constructor() { this.state = { model: { id: "m" }, thinkingLevel: "low", messages: [], isStreaming: false }; } subscribe() { return () => {}; } abort() {} async prompt() {} followUp() {} }`,
    ],
    [
      "./agents/engine-types",
      `export const extractEngineSnapshot = () => ({ modelId: "m", thinkingLevel: "low", isStreaming: false, hasStreamingMessage: false, pendingTools: [] }); export const filterVisibleMessages = (m) => m;`,
    ],
    [
      "./config",
      `export const getSettings = () => ({ model: "m", thinkingLevel: "low", autoConclusion: false });`,
    ],
    [
      "./llm",
      `export const clampThinking = (_, l) => l; export const completeText = async () => "{}"; export const getModel = (id) => ({ id });`,
    ],
    [
      "../llm",
      `export const clampThinking = (_, l) => l; export const isCliModel = () => false; export const streamFn = async () => {};`,
    ],
    [
      "./paper",
      `export const getItem = () => ({ key: "P1" }); export const paperKey = (r) => r.libraryID + ":" + r.itemKey; export const paperTitle = () => "Paper 1";`,
    ],
    ["./prompts", `export const buildSystemPrompt = () => "";`],
    ["./tools", `export const buildTools = () => []; export const localTools = () => [];`],
    ["./vision", `export const visionModelId = () => "v";`],
    ["../vision", `export const modelSupportsImages = () => true;`],
    [
      "./store",
      `
      export const updateSession = async () => {};
      export const saveMessages = async () => {};
      export const getSession = async () => null;
      export const getConclusionSource = async () => null;
      export const isTitleLocked = async () => false;
      export const saveSessionConclusion = async () => {};
      export const applyAutoConclusion = async () => {};
      `,
    ],
  ]);

  const { SessionRuntime } = await bundleAndImport("src/core/sessions.ts", stubs);
  const lookedUpIds: number[] = [];
  const prevZotero = (globalThis as any).Zotero;
  (globalThis as any).Zotero = {
    Items: {
      get: (id: number) => {
        lookedUpIds.push(id);
        return { id, libraryID: 1, key: "ATT1", deleted: false, parentItem: { key: "P1" } };
      },
    },
    logError() {},
  };

  try {
    const rt = new SessionRuntime(
      {
        id: "s1",
        libraryID: 1,
        itemKey: "P1",
        paperTitle: "Paper 1",
        title: "新会话",
        conclusion: "",
        model: "m",
        created: 1,
        updated: 1,
        messageCount: 0,
      },
      [],
      null,
      () => ({ ref: { libraryID: 1, itemKey: "P1" }, attachmentID: 42 }),
    );
    const idx = await rt.send("hello");
    assert.equal(idx, 0);
    assert.deepEqual(lookedUpIds, [42]);
  } finally {
    (globalThis as any).Zotero = prevZotero;
  }
});

test("libraryTools 仅暴露 library_search 与 search_annotations（已下线 4 个旧工具）", async () => {
  const { libraryTools } = await bundleAndImport(
    "src/core/tools/library-tools.ts",
    new Map([
      [
        "../paper",
        `
        export const creatorsString = () => "";
        export const getItem = () => null;
        export const paperTitle = (it) => it.key;
        export const topLevelItem = (it) => it?.parentItem || it;
        `,
      ],
      [
        "./common",
        `
        export const ok = (text, details = {}) => ({ content: [{ type: "text", text }], details });
        export const clip = (s, n) => String(s ?? "").slice(0, n);
        export const tool = (def) => def;
        `,
      ],
    ]),
  );
  const tools = libraryTools({
    paper: { libraryID: 1, itemKey: "PAPER1" },
    sessionId: "s1",
    notify: () => {},
  });
  const names = tools.map((t: any) => t.name).sort();
  assert.deepEqual(names, ["library_search", "search_annotations"]);
});
