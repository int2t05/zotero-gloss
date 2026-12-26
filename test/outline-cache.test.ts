import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

interface FakeItem {
  id: number;
  libraryID: number;
  key: string;
  itemTypeID?: number;
  parentItem?: FakeItem;
  deleted?: boolean;
  isAttachment: () => boolean;
  isAnnotation?: () => boolean;
  isNote?: () => boolean;
  isPDFAttachment?: () => boolean;
  isFileAttachment?: () => boolean;
  getAttachments?: () => number[];
  getBestAttachment?: () => Promise<FakeItem | null>;
  getCreators?: () => unknown[];
  getField?: (field: string) => string;
  getTags?: () => unknown[];
}

interface FakeZotero {
  Items: {
    get: (ids: number | number[]) => FakeItem | FakeItem[] | undefined;
    getByLibraryAndKey: (lib: number, key: string) => FakeItem | null;
  };
  ItemTypes?: { getName: () => string };
  PDFWorker?: {
    getFullText: (id: number) => Promise<{ text: string; totalPages: number }>;
  };
  Reader?: { _readers: unknown[] };
  Prefs: { get: () => unknown };
  logError?: (e: unknown) => never;
}

interface FakeOutlineChange {
  state: { status: string };
}

interface FakeTool {
  name: string;
  execute: (
    callId: string,
    args: Record<string, unknown>,
  ) => Promise<{ content: Array<{ text: string }> }>;
}

function makeOutline(label: string) {
  return {
    version: 1,
    kind: "research",
    oneLine: label,
    sections: [],
    relations: [],
    model: "test-model",
    created: 1,
  };
}

async function loadOutlineModule(zotero: FakeZotero, store: Map<string, string>) {
  const { outputFiles } = await build({
    entryPoints: ["src/core/outline/outline.ts"],
    bundle: true,
    format: "cjs",
    write: false,
    plugins: [
      {
        name: "mock-db-and-llm",
        setup(b) {
          b.onResolve({ filter: /^\.\.\/platform\/db$/ }, (args) =>
            args.importer.endsWith("outline.ts") ? { path: "mock-db", namespace: "mock" } : null,
          );
          b.onLoad({ filter: /^mock-db$/, namespace: "mock" }, () => ({
            contents: `
              export const kvGet = async (k) => globalThis.__kv.get(k) ?? null;
              export const kvSet = async (k, v) => { globalThis.__kv.set(k, v); };
              export const kvDelete = async (k) => { globalThis.__kv.delete(k); };
            `,
            loader: "js",
          }));
          b.onResolve({ filter: /^\.\.\/runtime\/llm$/ }, () => ({
            path: "mock-llm",
            namespace: "mock",
          }));
          b.onLoad({ filter: /^mock-llm$/, namespace: "mock" }, () => ({
            contents: `
              export const getModel = () => undefined;
              export const pickThinking = () => undefined;
              export const streamText = async () => JSON.stringify({
                kind: "research",
                one_line: "generated",
                sections: [{ key: "background", summary: "s", anchors: [{ page: 1, quote: "Hello world testing quote" }] }],
                relations: [],
              });
            `,
            loader: "js",
          }));
        },
      },
    ],
  });
  Reflect.set(globalThis, "__kv", store);
  const outFile = outputFiles[0];
  assert.ok(outFile !== undefined);
  return new Function("module", "Zotero", outFile.text + "\nreturn module.exports")({}, zotero);
}

test("单 PDF 文献：loadCachedOutline 迁移旧父条目键，clear 同步清理附件键与旧父键", async () => {
  const store = new Map<string, string>();
  const parent: FakeItem = {
    id: 1,
    libraryID: 1,
    key: "PARENT1",
    isAttachment: () => false,
    isAnnotation: () => false,
    isNote: () => false,
    getAttachments: () => [2],
  };
  const att: FakeItem = {
    id: 2,
    libraryID: 1,
    key: "ATT1",
    parentItem: parent,
    deleted: false,
    isAttachment: () => true,
    isPDFAttachment: () => true,
    isFileAttachment: () => true,
  };
  const items = new Map<number, FakeItem>([
    [1, parent],
    [2, att],
  ]);
  const byKey = new Map<string, FakeItem>([
    ["1/PARENT1", parent],
    ["1/ATT1", att],
  ]);
  const zotero: FakeZotero = {
    Items: {
      get: (ids: number | number[]) =>
        Array.isArray(ids)
          ? ids.map((id) => items.get(id)).filter((x): x is FakeItem => x !== undefined)
          : items.get(ids),
      getByLibraryAndKey: (lib: number, key: string) => byKey.get(`${lib}/${key}`) || null,
    },
    Prefs: { get: () => undefined },
  };
  const { OutlineService, loadCachedOutline } = await loadOutlineModule(zotero, store);
  const legacy = makeOutline("legacy");
  store.set("outline:v1:1/PARENT1", JSON.stringify(legacy));

  const loaded = await loadCachedOutline({ libraryID: 1, itemKey: "PARENT1" });
  assert.equal(loaded?.oneLine, "legacy");
  assert.ok(store.has("outline:v1:1/ATT1"), "应迁移写入权威附件键");

  const service = new OutlineService();
  await service.clear({ libraryID: 1, itemKey: "PARENT1" });
  assert.equal(store.has("outline:v1:1/ATT1"), false, "clear 应删除权威附件键");
  assert.equal(store.has("outline:v1:1/PARENT1"), false, "clear 应同时删除唯一 PDF 对应的旧父键");
  assert.equal(await loadCachedOutline({ libraryID: 1, itemKey: "PARENT1" }), null);
});

test("多 PDF 文献：pump 写入权威主附件键，不迁移旧父键，clear 仅删除主附件键", async () => {
  const store = new Map<string, string>();
  const parent: FakeItem = {
    id: 1,
    libraryID: 1,
    key: "PARENT2",
    isAttachment: () => false,
    isAnnotation: () => false,
    isNote: () => false,
    getAttachments: () => [2, 3],
    getCreators: () => [],
    getField: (f: string) => (f === "title" ? "Multi PDF" : ""),
    getTags: () => [],
  };
  const att1: FakeItem = {
    id: 2,
    libraryID: 1,
    key: "ATT_A",
    parentItem: parent,
    deleted: false,
    isAttachment: () => true,
    isPDFAttachment: () => true,
    isFileAttachment: () => true,
  };
  const att2: FakeItem = {
    id: 3,
    libraryID: 1,
    key: "ATT_B",
    parentItem: parent,
    deleted: false,
    isAttachment: () => true,
    isPDFAttachment: () => true,
    isFileAttachment: () => true,
  };
  const items = new Map<number, FakeItem>([
    [1, parent],
    [2, att1],
    [3, att2],
  ]);
  const byKey = new Map<string, FakeItem>([
    ["1/PARENT2", parent],
    ["1/ATT_A", att1],
    ["1/ATT_B", att2],
  ]);
  const zotero: FakeZotero = {
    Items: {
      get: (ids: number | number[]) =>
        Array.isArray(ids)
          ? ids.map((id) => items.get(id)).filter((x): x is FakeItem => x !== undefined)
          : items.get(ids),
      getByLibraryAndKey: (lib: number, key: string) => byKey.get(`${lib}/${key}`) || null,
    },
    ItemTypes: { getName: () => "journalArticle" },
    PDFWorker: { getFullText: async () => ({ text: "Hello world testing quote", totalPages: 1 }) },
    Prefs: { get: () => undefined },
    logError: (e: unknown) => {
      throw e;
    },
  };
  const { OutlineService, loadCachedOutline } = await loadOutlineModule(zotero, store);
  store.set("outline:v1:1/PARENT2", JSON.stringify(makeOutline("legacy")));
  store.set("outline:v1:1/ATT_B", JSON.stringify(makeOutline("att-b")));

  assert.equal(
    await loadCachedOutline({ libraryID: 1, itemKey: "PARENT2" }),
    null,
    "多 PDF 不得迁移旧父键",
  );
  assert.equal((await loadCachedOutline({ libraryID: 1, itemKey: "ATT_B" }))?.oneLine, "att-b");

  const service = new OutlineService();
  const done = new Promise<void>((resolve) => {
    service.changes.on((ch: FakeOutlineChange) => {
      if (ch.state.status === "ready" || ch.state.status === "error") resolve();
    });
  });
  service.generate({ libraryID: 1, itemKey: "PARENT2" });
  await done;

  assert.ok(store.has("outline:v1:1/ATT_A"), "pump 应写入主 PDF 附件键而非父键");
  const legacyRaw = store.get("outline:v1:1/PARENT2");
  assert.ok(legacyRaw !== undefined, "旧父键缓存应保留");
  assert.equal(JSON.parse(legacyRaw).oneLine, "legacy", "不得覆盖旧父键");
  assert.equal(
    (await loadCachedOutline({ libraryID: 1, itemKey: "PARENT2" }))?.oneLine,
    "generated",
  );

  await service.clear({ libraryID: 1, itemKey: "PARENT2" });
  assert.equal(store.has("outline:v1:1/ATT_A"), false);
  assert.equal(store.has("outline:v1:1/ATT_B"), true, "不得误删其他附件缓存");
  assert.equal(store.has("outline:v1:1/PARENT2"), true, "多 PDF 时不得误删旧父键");
});

test("无 PDF 附件时回退使用 ref 键读写与清除", async () => {
  const store = new Map<string, string>();
  const item: FakeItem = {
    id: 10,
    libraryID: 2,
    key: "NO_PDF",
    isAttachment: () => false,
    isAnnotation: () => false,
    isNote: () => false,
    getAttachments: () => [],
    getBestAttachment: async () => null,
  };
  const zotero: FakeZotero = {
    Items: {
      get: () => [],
      getByLibraryAndKey: (lib: number, key: string) =>
        lib === 2 && key === "NO_PDF" ? item : null,
    },
    Prefs: { get: () => undefined },
  };
  const { OutlineService, loadCachedOutline } = await loadOutlineModule(zotero, store);
  store.set("outline:v1:2/NO_PDF", JSON.stringify(makeOutline("fallback")));
  assert.equal((await loadCachedOutline({ libraryID: 2, itemKey: "NO_PDF" }))?.oneLine, "fallback");

  const service = new OutlineService();
  await service.clear({ libraryID: 2, itemKey: "NO_PDF" });
  assert.equal(store.has("outline:v1:2/NO_PDF"), false);
});

test("paper_overview 在多 PDF 场景下仅返回当前附件的纯原始 PDF 信息", async () => {
  const parent: FakeItem = {
    id: 1,
    libraryID: 1,
    key: "PARENT_KEY",
    itemTypeID: 1,
    isAttachment: () => false,
    isAnnotation: () => false,
    isNote: () => false,
    getAttachments: () => [2, 3],
    getCreators: () => [],
    getField: (f: string) => (f === "title" ? "Test Paper" : ""),
    getTags: () => [],
  };
  const attA: FakeItem = {
    id: 2,
    libraryID: 1,
    key: "ATT_A",
    parentItem: parent,
    deleted: false,
    isAttachment: () => true,
    isPDFAttachment: () => true,
    isFileAttachment: () => true,
  };
  const attB: FakeItem = {
    id: 3,
    libraryID: 1,
    key: "ATT_B",
    parentItem: parent,
    deleted: false,
    isAttachment: () => true,
    isPDFAttachment: () => true,
    isFileAttachment: () => true,
  };
  const items = new Map<number, FakeItem>([
    [1, parent],
    [2, attA],
    [3, attB],
  ]);
  const fullTextCalls: number[] = [];
  const zotero: FakeZotero = {
    Items: {
      get: (ids: number | number[]) =>
        Array.isArray(ids)
          ? ids.map((id) => items.get(id)).filter((x): x is FakeItem => x !== undefined)
          : items.get(ids),
      getByLibraryAndKey: (lib: number, key: string) =>
        lib === 1 && key === "PARENT_KEY" ? parent : null,
    },
    ItemTypes: { getName: () => "journalArticle" },
    PDFWorker: {
      getFullText: async (id: number) => {
        fullTextCalls.push(id);
        return { text: "Hello world", totalPages: 1 };
      },
    },
    Reader: { _readers: [] },
    Prefs: { get: () => undefined },
  };
  const { outputFiles } = await build({
    entryPoints: ["src/core/pdf/paper-tools.ts"],
    bundle: true,
    format: "cjs",
    write: false,
  });
  const outFile = outputFiles[0];
  assert.ok(outFile !== undefined);
  const { paperTools } = new Function("module", "Zotero", outFile.text + "\nreturn module.exports")(
    {},
    zotero,
  );
  const tools: FakeTool[] = paperTools({
    paper: { libraryID: 1, itemKey: "PARENT_KEY" },
    currentAttachment: () => attB,
  });
  const overview = tools.find((t) => t.name === "paper_overview");
  assert.ok(overview);
  const res = await overview.execute("call-1", {});
  assert.deepEqual(fullTextCalls, [3]);
  assert.doesNotMatch(res.content[0]?.text ?? "", /Paper outline|annotations:|AI chat sessions/i);
});
