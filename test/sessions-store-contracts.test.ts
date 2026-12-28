import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

interface SavedAnnotationFixture {
  type?: string;
  comment?: string;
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

test("store 显式校验 db 已打开，且原子事务更新自动/手动标题并清理旧表引用", async () => {
  const store = await bundleAndImport("src/core/sessions/store.ts", new Map());
  await assert.rejects(() => store.getSession("s1"), /not open/i);
  await assert.rejects(() => store.getActiveSessionId("1/P1"), /not open/i);
  await assert.rejects(() => store.applyAutoTitle("s1", "标题"), /not open/i);

  const ops: string[] = [];
  const kv = new Map<string, string>();
  const sessions = new Map<string, { title: string; updated: number }>();
  sessions.set("s1", { title: "旧标题", updated: 0 });
  let txDepth = 0;

  const restoreZotero = setGlobalZotero({
    locked: false,
    addShutdownListener() {},
    logError() {},
    DBConnection: class {
      async queryAsync(sql: string, params: readonly unknown[] = []) {
        ops.push(`tx=${txDepth}:${sql.replace(/\s+/g, " ").trim()}`);
        if (sql.startsWith("INSERT OR REPLACE INTO kv")) {
          const [key, val] = params;
          if (typeof key === "string" && typeof val === "string") kv.set(key, val);
        } else if (sql.startsWith("DELETE FROM kv WHERE key = ?")) {
          const [key] = params;
          if (typeof key === "string") kv.delete(key);
        } else if (sql.startsWith("UPDATE sessions SET title = ?, updated = ?")) {
          const [title, updated, id] = params;
          const row = typeof id === "string" ? sessions.get(id) : undefined;
          if (row && typeof title === "string" && typeof updated === "number") {
            row.title = title;
            row.updated = updated;
          }
        }
        return [];
      }
      async valueQueryAsync(sql: string, params: readonly unknown[] = []) {
        if (sql.includes("FROM kv") && typeof params[0] === "string") return kv.get(params[0]);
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
  });

  try {
    await store.openStore();

    kv.set("cli:s1", "native");
    kv.set("cli:s2", "other");
    await store.saveMessages("s1", [], 0, { resetCli: true });
    assert.equal(kv.has("cli:s1"), false);
    assert.equal(kv.get("cli:s2"), "other");
    assert.ok(ops.includes("tx=1:DELETE FROM kv WHERE key = ?"));
    await store.setActiveSessionId("1/P1", "s1");
    assert.equal(await store.getActiveSessionId("1/P1"), "s1");

    await store.createSession({
      id: "s2",
      libraryID: 1,
      itemKey: "P1",
      paperTitle: "Paper 1",
      title: "新会话",
      model: "m",
    });
    assert.ok(
      ops.some((o) => o.includes("INSERT INTO sessions") && !o.includes("conclusion")),
      "createSession 不应再写入 conclusion 列",
    );

    await store.searchSessions({ query: "注意力" });
    assert.ok(
      ops.every((o) => !o.includes("conclusion LIKE")),
      "searchSessions 不应再查询 conclusion 列",
    );

    await store.applyAutoTitle("s1", "自动标题");
    assert.equal(sessions.get("s1")?.title, "自动标题");
    assert.equal(await store.isTitleLocked("s1"), true);
    assert.equal(kv.get("titleLocked:s1"), "auto");
    assert.ok(ops.some((o) => o.startsWith("tx=1:UPDATE sessions SET title = ?, updated = ?")));
    assert.ok(ops.some((o) => o.startsWith("tx=1:INSERT OR REPLACE INTO kv")));

    await store.renameSession("s1", "手动标题");
    assert.equal(sessions.get("s1")?.title, "手动标题");
    assert.equal(await store.isTitleLocked("s1"), true);
    assert.equal(kv.get("titleLocked:s1"), "1");

    // CLI 会话映射读写已迁出 store，由 workspace 直连 platform/db；deleteSession 仍同事务清理 cli:<id>。
    assert.equal(store.getCliState, undefined);
    assert.equal(store.setCliState, undefined);
    kv.set("cli:s1", '{"provider":"codex","nativeId":"n1","synced":1}');
    await store.deleteSession("s1", "1/P1");
    assert.ok(
      ops.some((o) => o.startsWith("tx=1:DELETE FROM kv WHERE key IN (?, ?)")),
      "deleteSession 应在同一事务中清理 titleLocked 与 cli 键",
    );

    // 建表语句仍保留旧 conclusion 列，兼容既有 SQLite 文件
    assert.ok(
      ops.some(
        (o) =>
          o.includes("CREATE TABLE IF NOT EXISTS sessions") &&
          o.includes("conclusion TEXT NOT NULL DEFAULT ''"),
      ),
    );
  } finally {
    await store.closeStore();
    restoreZotero();
  }
});

test("workspace.getCliState / setCliState 直接经 platform/db 读写并校验格式", async () => {
  const kv = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  const prevKv = g["__testWorkspaceKv"];
  g["__testWorkspaceKv"] = kv;
  try {
    const workspace = await bundleAndImport(
      "src/core/runtime/agents/workspace.ts",
      new Map([
        ["../../platform/config", `export const getSettings = () => ({ cliWorkspaceRoot: "" });`],
        ["../mcp/protocol", `export const MCP_SERVER_NAME = "gloss";`],
        [
          "../../pdf/paper",
          `export const getItem = () => null; export const paperMetadata = () => ({}); export const paperTitle = () => "";`,
        ],
        [
          "../../platform/db",
          `
          export const kvGet = async (k) => globalThis.__testWorkspaceKv.get(k) ?? null;
          export const kvSet = async (k, v) => { globalThis.__testWorkspaceKv.set(k, v); };
          export const kvDelete = async (k) => { globalThis.__testWorkspaceKv.delete(k); };
          `,
        ],
      ]),
    );

    await workspace.setCliState("s1", { provider: "codex", nativeId: "n1", synced: 2 });
    assert.equal(kv.get("cli:s1"), '{"provider":"codex","nativeId":"n1","synced":2}');
    assert.deepEqual(await workspace.getCliState("s1"), {
      provider: "codex",
      nativeId: "n1",
      synced: 2,
    });

    kv.set("cli:s1", "{broken");
    assert.equal(await workspace.getCliState("s1"), null);
    kv.set("cli:s1", '{"provider":"codex"}');
    assert.equal(await workspace.getCliState("s1"), null);

    await workspace.setCliState("s1", null);
    assert.equal(kv.has("cli:s1"), false);
    assert.equal(await workspace.getCliState("s1"), null);
  } finally {
    g["__testWorkspaceKv"] = prevKv;
  }
});

test("workspace.removeWorkspace 在 Windows 盘符路径忽略大小写，在 POSIX 与越界路径严格拒绝", async () => {
  const removed: string[] = [];
  const hadPathUtils = Object.hasOwn(globalThis, "PathUtils");
  const prevPathUtils: unknown = Reflect.get(globalThis, "PathUtils");
  const hadIOUtils = Object.hasOwn(globalThis, "IOUtils");
  const prevIOUtils: unknown = Reflect.get(globalThis, "IOUtils");
  const stubMap = new Map([
    ["../../platform/config", `export const getSettings = () => ({ cliWorkspaceRoot: "" });`],
    ["../mcp/protocol", `export const MCP_SERVER_NAME = "gloss";`],
    [
      "../../pdf/paper",
      `export const getItem = () => null; export const paperMetadata = () => ({}); export const paperTitle = () => "";`,
    ],
    [
      "../../platform/db",
      `export const kvGet = async () => null; export const kvSet = async () => {}; export const kvDelete = async () => {};`,
    ],
  ]);
  const workspace = await bundleAndImport("src/core/runtime/agents/workspace.ts", stubMap, {
    fresh: true,
  });
  let restoreZotero = () => {};
  try {
    Reflect.set(globalThis, "IOUtils", {
      remove: async (dir: string) => {
        removed.push(dir);
      },
    });
    // Windows 盘符与大小写差异放行，越界与目录穿越仍拒绝
    restoreZotero = setGlobalZotero({
      isWin: true,
      DataDirectory: { dir: "C:\\Users\\Alice\\Zotero" },
    });
    Reflect.set(globalThis, "PathUtils", {
      join: (...parts: string[]) => parts.join("\\"),
      filename: (p: string) => p.split(/[\\/]/).pop() ?? "",
    });
    await workspace.removeWorkspace("c:\\Users\\Alice\\Zotero\\gloss\\papers\\1_ABCD");
    await workspace.removeWorkspace("C:\\USERS\\alice\\zotero\\gloss\\papers\\1_ABCD");
    await workspace.removeWorkspace("c:/Users/Alice/Zotero/gloss/papers/1_ABCD");
    assert.deepEqual(removed, [
      "c:\\Users\\Alice\\Zotero\\gloss\\papers\\1_ABCD",
      "C:\\USERS\\alice\\zotero\\gloss\\papers\\1_ABCD",
      "c:/Users/Alice/Zotero/gloss/papers/1_ABCD",
    ]);
    for (const bad of [
      "C:\\Users\\Alice\\Zotero\\gloss\\papers\\..\\1_ABCD",
      "D:\\Users\\Alice\\Zotero\\gloss\\papers\\1_ABCD",
      "C:\\Other\\Zotero\\gloss\\papers\\1_ABCD",
      "C:\\Users\\Alice\\Zotero\\gloss\\papers\\1_ABCD\\sub",
    ]) {
      await assert.rejects(() => workspace.removeWorkspace(bad), /只能删除工作区目录内的文件夹/);
    }
    restoreZotero();

    // POSIX 路径维持大小写敏感
    removed.length = 0;
    restoreZotero = setGlobalZotero({
      isWin: false,
      DataDirectory: { dir: "/home/alice/Zotero" },
    });
    Reflect.set(globalThis, "PathUtils", {
      join: (...parts: string[]) => parts.join("/"),
      filename: (p: string) => p.split("/").pop() ?? "",
    });
    await workspace.removeWorkspace("/home/alice/Zotero/gloss/papers/1_ABCD");
    assert.deepEqual(removed, ["/home/alice/Zotero/gloss/papers/1_ABCD"]);
    for (const bad of [
      "/Home/alice/Zotero/gloss/papers/1_ABCD",
      "/home/alice/Zotero/gloss/papers/../1_ABCD",
      "/tmp/Zotero/gloss/papers/1_ABCD",
    ]) {
      await assert.rejects(() => workspace.removeWorkspace(bad), /只能删除工作区目录内的文件夹/);
    }
  } finally {
    restoreZotero();
    if (hadPathUtils) Reflect.set(globalThis, "PathUtils", prevPathUtils);
    else Reflect.deleteProperty(globalThis, "PathUtils");
    if (hadIOUtils) Reflect.set(globalThis, "IOUtils", prevIOUtils);
    else Reflect.deleteProperty(globalThis, "IOUtils");
  }
});

test("annotate.saveSelectionAsHighlight 与 saveImageAnnotation 内置 markdownToComment", async () => {
  const saved: SavedAnnotationFixture[] = [];
  const restoreZotero = setGlobalZotero({
    DataObjectUtilities: { generateKey: () => "ANNKEY1" },
    Annotations: {
      saveFromJSON: async (_att: unknown, json: SavedAnnotationFixture) => {
        saved.push(json);
      },
    },
  });
  try {
    const annotate = await bundleAndImport(
      "src/core/annotation/annotate.ts",
      new Map([
        [
          "../platform/config",
          `export const getSettings = () => ({ annotationColor: "#a28ae5", annotationTag: "AI", readingColors: {} });`,
        ],
        [
          "../pdf/paper",
          `export const findByKeyAcrossLibraries = () => null; export const getMainAttachment = async () => null;`,
        ],
        [
          "../platform/reader-utils",
          `export const ensureReader = async () => null; export const getPageCount = async () => 0; export const getPageData = async () => ({ chars: [], viewBox: [0,0,100,100] }); export const getPageLabel = async () => "1"; export const getCurrentPageIndex = () => 0;`,
        ],
        [
          "../pdf/text",
          `export const buildCharIndex = () => null; export const charsText = () => ""; export const findQuote = () => null; export const getRangeRects = () => []; export const pageOrder = () => [];`,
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
    assert.equal(saved[0]?.type, "highlight");
    assert.equal(saved[0]?.comment, "<b>重点</b> 内容");
    assert.equal(saved[1]?.type, "image");
    assert.equal(saved[1]?.comment, "<b>图注</b> 内容");
  } finally {
    restoreZotero();
  }
});

test("SessionRuntime.send 使用注入的 getContext 而非直接依赖全局 Zotero.Gloss.context", async () => {
  const stubs = new Map<string, string>([
    [
      "@earendil-works/pi-agent-core",
      `export class Agent { constructor() { this.state = { model: { id: "m" }, thinkingLevel: "low", messages: [], isStreaming: false }; } subscribe() { return () => {}; } abort() {} async prompt() {} }`,
    ],
    [
      "./engine",
      `export class CliAgentEngine { constructor() { this.state = { model: { id: "m" }, thinkingLevel: "low", messages: [], isStreaming: false }; } subscribe() { return () => {}; } abort() {} async prompt() {} }`,
    ],
    [
      "../runtime/agents/engine-types",
      `export const extractEngineSnapshot = () => ({ modelId: "m", thinkingLevel: "low", isStreaming: false, hasStreamingMessage: false, pendingTools: [] }); export const filterVisibleMessages = (m) => m;`,
    ],
    [
      "../platform/config",
      `export const getSettings = () => ({ model: "m", thinkingLevel: "low" });`,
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
      export const newSessionID = () => "s_new";
      export const createSession = async (meta) => ({ ...meta, created: 1, updated: 1, messageCount: 0 });
      export const listSessionsForPaper = async () => [];
      export const getActiveSessionId = async () => null;
      export const setActiveSessionId = async () => {};
      export const loadMessages = async () => [];
      export const renameSession = async () => {};
      export const deleteSession = async () => {};
      export const updateSession = async () => {};
      export const saveMessages = async () => {};
      export const getSession = async () => null;
      export const isTitleLocked = async () => false;
      export const applyAutoTitle = async () => {};
      `,
    ],
  ]);

  const { SessionRuntime } = await bundleAndImport("src/core/sessions/sessions.ts", stubs);
  const lookedUpIds: number[] = [];
  const restoreZotero = setGlobalZotero({
    Items: {
      get: (id: number) => {
        lookedUpIds.push(id);
        return { id, libraryID: 1, key: "ATT1", deleted: false, parentItem: { key: "P1" } };
      },
    },
    logError() {},
  });

  try {
    const rt = new SessionRuntime(
      {
        id: "s1",
        libraryID: 1,
        itemKey: "P1",
        paperTitle: "Paper 1",
        title: "新会话",
        model: "m",
        created: 1,
        updated: 1,
        messageCount: 0,
      },
      [],
      () => ({ ref: { libraryID: 1, itemKey: "P1" }, attachmentID: 42 }),
    );
    const idx = await rt.send("hello");
    assert.equal(idx, 0);
    assert.deepEqual(lookedUpIds, [42]);
  } finally {
    restoreZotero();
  }
});

test("libraryTools 仅暴露 library_search（search_annotations 已迁入 annotation 模块）", async () => {
  const { libraryTools } = await bundleAndImport(
    "src/core/integrations/library/library-tools.ts",
    new Map([
      [
        "../../pdf/paper",
        `
        export const creatorsString = () => "";
        export const getItem = () => null;
        export const paperTitle = (it) => it.key;
        export const topLevelItem = (it) => it?.parentItem || it;
        `,
      ],
      [
        "../common",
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
  const names = tools.map((t: { name: string }) => t.name).sort();
  assert.deepEqual(names, ["library_search"]);
});

test("跨文献筛选和批删在 SQLite 中隔离论文与活动指针", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const store = await bundleAndImport("src/core/sessions/store.ts", new Map(), { fresh: true });
  let transactions = 0;
  const restore = setGlobalZotero({
    addShutdownListener() {},
    DBConnection: class {
      async queryAsync(sql: string, params: (string | number)[] = []) {
        assert.doesNotMatch(sql, /^SELECT .*conclusion/i);
        return db.prepare(sql).all(...params);
      }
      async executeTransaction(fn: () => Promise<void>) {
        transactions++;
        db.exec("BEGIN");
        await fn();
        db.exec("COMMIT");
      }
      async closeDatabase() {}
    },
  });
  try {
    await store.openStore();
    db.exec(`INSERT INTO sessions(id,libraryID,itemKey,title,paperTitle,created,updated,messageCount) VALUES
 ('a',1,'P','%_\\','',1,2,0),('b',2,'P','XX\\','',1,3,1),('c',1,'Q','','%_\\',1,1,1)`);
    const ids = async (opts = {}) =>
      (await store.listAllSessions(opts)).map((m: { id: string }) => m.id);
    assert.deepEqual(await ids(), ["b", "a", "c"]);
    assert.deepEqual(await ids({ filter: "current", currentPaper: null }), []);
    assert.deepEqual(
      await ids({ filter: "current", currentPaper: { libraryID: 1, itemKey: "P" } }),
      ["a"],
    );
    assert.deepEqual(await ids({ filter: "empty" }), ["a"]);
    assert.deepEqual(await store.listEmptySessionIds(), ["a"]);
    assert.deepEqual(await ids({ query: " %_\\ " }), ["a", "c"]);
    assert.deepEqual(await ids({ query: "%" }), ["a", "c"]);
    assert.deepEqual(await ids({ query: "_" }), ["a", "c"]);
    assert.deepEqual(await ids({ query: "\\" }), ["b", "a", "c"]);

    // searchSessions 与 listAllSessions 共用 LIKE 转义口径（覆盖 title / paperTitle / messages.data）
    db.exec(
      `INSERT INTO sessions(id,libraryID,itemKey,title,paperTitle,created,updated,messageCount) VALUES ('d',3,'R','普通','',1,0,1)`,
    );
    db.exec(
      `INSERT INTO messages VALUES ('b',1,'user','{"role":"user","content":"含100%与a_b及x\\\\y"}',1)`,
    );
    const searchIds = async (query: string) =>
      (await store.searchSessions({ query })).map((m: { id: string }) => m.id);
    assert.deepEqual(await searchIds("%"), ["b", "c"]);
    assert.deepEqual(await searchIds("_"), ["b", "c"]);
    assert.deepEqual(await searchIds("\\"), ["b", "c"]);
    assert.deepEqual(await searchIds("100%"), ["b"]);
    assert.deepEqual(await searchIds("a_b"), ["b"]);
    assert.deepEqual(await searchIds("XX\\"), ["b"]);
    assert.deepEqual(await searchIds("x\\\\y"), ["b"]);
    assert.deepEqual(await searchIds("100_"), []);
    assert.deepEqual(await searchIds("a%b"), []);
    db.exec(
      `DELETE FROM messages WHERE sessionID = 'b' AND seq = 1; DELETE FROM sessions WHERE id = 'd'`,
    );
    // 真实 paperKey(ref) 使用斜杠格式 libraryID/itemKey，严禁用冒号假绿。
    db.exec(`INSERT INTO kv VALUES ('titleLocked:a','1'),('cli:a','native'),('active:1/P','a'),('active:1/Q','b'),('cli:b','keep');
 INSERT INTO messages VALUES ('c',0,'user','{}',1),('b',0,'user','{}',1)`);
    assert.deepEqual(await store.deleteSessions([""]), []);
    assert.equal(transactions, 0);
    const removed = await store.deleteSessions([
      "a",
      "a",
      ...Array.from({ length: 200 }, (_, i) => String(i)),
      "c",
    ]);
    assert.deepEqual(
      removed.map((m: { id: string }) => m.id),
      ["a", "c"],
    );
    assert.equal(transactions, 1);
    assert.deepEqual(await ids(), ["b"]);
    assert.deepEqual(
      db
        .prepare("SELECT key FROM kv ORDER BY key")
        .all()
        .map((r) => r["key"]),
      ["active:1/Q", "cli:b"],
    );
    assert.deepEqual(
      db
        .prepare("SELECT sessionID FROM messages")
        .all()
        .map((r) => r["sessionID"]),
      ["b"],
    );
  } finally {
    await store.closeStore();
    restore();
    db.close();
  }
});
