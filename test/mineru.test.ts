import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleAndImport } from "./helpers/stub-bundle.ts";
import { createMinerParser, minerPages } from "../src/core/pdf/mineru-parser.ts";

const blocks = [
  { type: "text", text: "Method", text_level: 1, page_idx: 0 },
  { type: "equation", text: "$$x=1$$", page_idx: 2 },
  { type: "table", table_body: "<table>测量</table>", page_idx: 2 },
];
test("按物理页保留空页、章节、公式和表格，拒绝无有效页码的正文", () => {
  assert.deepEqual(minerPages(blocks), ["# Method", "", "$$x=1$$\n\n<table>测量</table>"]);
  assert.throws(() => minerPages([{ type: "text", text: "bad", page_idx: -1 }]));
});

const pdf = new TextEncoder().encode("%PDF-1.7");
const signal = new AbortController().signal;
test("官方 API 只向任务接口发 Key，签名上传和下载禁止重定向", async () => {
  const calls: string[] = [];
  const parser = createMinerParser(
    "",
    "private",
    async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, "error");
      assert.equal(init?.credentials, "omit");
      assert.equal(
        new Headers(init?.headers).get("Authorization"),
        String(url).startsWith("https://mineru.net/") ? "Bearer private" : null,
      );
      if (init?.method === "POST")
        return Response.json({
          code: 0,
          data: { batch_id: "one", file_urls: ["https://oss.example/upload"] },
        });
      if (init?.method === "PUT") {
        assert.deepEqual(init.body, pdf);
        return new Response();
      }
      if (String(url).endsWith("/one"))
        return Response.json({
          code: 0,
          data: { extract_result: [{ state: "done", full_zip_url: "https://oss.example/output" }] },
        });
      return new Response("zip");
    },
    async () => blocks,
  );
  assert.equal((await parser(pdf, signal))[0], "# Method");
  assert.deepEqual(calls, [
    "https://mineru.net/api/v4/file-urls/batch",
    "https://oss.example/upload",
    "https://mineru.net/api/v4/extract-results/batch/one",
    "https://oss.example/output",
  ]);
});
test("自部署表单保留分页，禁止明文远程上传", async () => {
  const parser = createMinerParser("http://127.0.0.1:8000", "", async (url, init) => {
    assert.equal(url, "http://127.0.0.1:8000/file_parse");
    assert.ok(init?.body instanceof FormData);
    assert.equal(init.body.get("return_content_list"), "true");
    return Response.json({ results: { paper: { content_list: JSON.stringify(blocks) } } });
  });
  assert.equal((await parser(pdf, signal)).length, 3);
  assert.throws(() => createMinerParser("http://remote.example", "key"));
});

test("工具读正文不上载，重启命中缓存，文件变更、禁用或失败时走内置提取", async (t) => {
  const cache = new Map();
  const prefs: Record<string, unknown> = {
    minerEnabled: true,
    minerBaseUrl: "http://localhost:8000",
  };
  let time = 1;
  const att = {
    libraryID: 1,
    id: 1,
    key: "TEST",
    isAttachment: () => true,
    isPDFAttachment: () => true,
    getFilePathAsync: async () => "fixture.pdf",
  };
  const g = globalThis as Record<string, unknown>;
  g["cache"] = cache;
  g["Zotero"] = {
    Prefs: { get: (key: string) => prefs[key.slice("extensions.gloss.".length)] },
    PDFWorker: { getFullText: async () => ({ text: "builtin" }) },
  };
  g["IOUtils"] = {
    stat: async () => ({ lastModified: time, size: pdf.length }),
    read: async () => pdf,
  };
  t.after(() => {
    for (const k of ["cache", "Zotero", "IOUtils"]) delete g[k];
  });
  const request = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ results: { paper: { content_list: blocks } } }),
  );
  const stubs = new Map([
    [
      "../platform/db",
      `export const kvGet=async k=>globalThis.cache.get(k);export const kvSet=async(k,v)=>globalThis.cache.set(k,v);export const kvPrefixBytes=async()=>0;export const kvDeletePrefix=async()=>{};`,
    ],
  ]);
  const load = () => bundleAndImport("src/core/pdf/paper.ts", stubs, { fresh: true });
  const miner = await bundleAndImport("src/core/pdf/mineru.ts", stubs);
  const paper = await load();
  assert.equal((await paper.getPaperText(att)).source, "pdf");
  await miner.parsePdf(att, false);
  assert.equal(request.mock.callCount(), 0);
  await miner.parsePdf(att, true);
  prefs["minerAuto"] = true;
  await miner.parsePdf(att, false);
  assert.equal(request.mock.callCount(), 1);
  const text = await (await load()).getPaperText(att);
  assert.equal(text.source, "mineru");
  assert.deepEqual(text.headings, [{ page: 0, title: "Method", offset: 0 }]);
  assert.match(text.pages[2], /测量/);
  prefs["minerEnabled"] = false;
  assert.equal((await paper.getPaperText(att)).source, "pdf");
  prefs["minerEnabled"] = true;
  time++;
  assert.equal((await paper.getPaperText(att)).source, "pdf");
  request.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(miner.parsePdf(att, true), /503/);
  assert.equal((await paper.getPaperText(att)).source, "pdf");
  request.mock.mockImplementation(async () => {
    miner.cancelMiner();
    return Response.json({ results: { paper: { content_list: blocks } } });
  });
  await assert.rejects(miner.parsePdf(att, true), /取消/);
  assert.equal((await paper.getPaperText(att)).source, "pdf");
});

test("SQLite 重开后按 UTF-8 字节统计，精确匹配前缀且清理保留其他业务数据", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gloss-test-"));
  const g = globalThis as Record<string, unknown>;
  const db = await bundleAndImport("src/core/platform/db.ts", new Map(), { fresh: true });
  g["__testDb"] = db;
  const miner = await bundleAndImport(
    "src/core/pdf/mineru.ts",
    new Map([
      [
        "../platform/db",
        `export const kvGet=(...a)=>globalThis.__testDb.kvGet(...a);
         export const kvSet=(...a)=>globalThis.__testDb.kvSet(...a);
         export const kvPrefixBytes=(...a)=>globalThis.__testDb.kvPrefixBytes(...a);
         export const kvDeletePrefix=(...a)=>globalThis.__testDb.kvDeletePrefix(...a);`,
      ],
    ]),
    { fresh: true },
  );
  t.after(async () => {
    await db.closeDb();
    delete g["__testDb"];
    delete g["Zotero"];
    rmSync(dir, { recursive: true, force: true });
  });
  g["Zotero"] = {
    addShutdownListener: () => {},
    DBConnection: class {
      db = new DatabaseSync(join(dir, "test.sqlite"));
      queryAsync(sql: string, args: string[] = []) {
        this.db.prepare(sql).run(...args);
      }
      valueQueryAsync(sql: string, args: string[] = []) {
        return Object.values(this.db.prepare(sql).get(...args) ?? {})[0];
      }
      closeDatabase() {
        this.db.close();
      }
    },
  };
  await db.openDb();
  await db.kvSet("mineru:1/ATT", "论文");
  await db.kvSet("outline:1/ATT", "保留");
  await db.kvSet("wild*?[1]:a", "甲");
  await db.kvSet("wildXYZ:b", "乙");
  await db.closeDb();
  await db.openDb();
  assert.equal(await db.kvGet("mineru:1/ATT"), "论文");
  assert.equal(await db.kvPrefixBytes("mineru:"), 6);
  assert.equal(await miner.minerCacheBytes(), 6);
  await assert.rejects(() => db.kvPrefixBytes(""), /prefix/i);
  await assert.rejects(() => db.kvDeletePrefix(""), /prefix/i);
  assert.equal(await db.kvGet("outline:1/ATT"), "保留");
  assert.equal(await db.kvPrefixBytes("wild*?[1]:"), 3);
  await db.kvDeletePrefix("wild*?[1]:");
  assert.equal(await db.kvGet("wild*?[1]:a"), null);
  assert.equal(await db.kvGet("wildXYZ:b"), "乙");
  await db.kvDelete("wildXYZ:b");
  assert.equal(await db.kvGet("wildXYZ:b"), null);
  await miner.clearMinerCache();
  assert.equal(await miner.minerCacheBytes(), 0);
  assert.equal(await db.kvGet("outline:1/ATT"), "保留");
});

test("openDb 并发复用同一连接，建表失败清理临时连接且 closeDb 先摘除引用", async (t) => {
  const g = globalThis as Record<string, unknown>;
  const db = await bundleAndImport("src/core/platform/db.ts", new Map(), { fresh: true });
  let opens = 0;
  let closes = 0;
  let failSchema = true;
  let releaseSchema!: () => void;
  let resolveClose!: () => void;
  const schemaGate = new Promise<void>((resolve) => {
    releaseSchema = resolve;
  });
  t.after(async () => {
    await db.closeDb();
    delete g["Zotero"];
  });
  g["Zotero"] = {
    locked: false,
    addShutdownListener: () => {},
    logError: () => {},
    DBConnection: class {
      constructor() {
        opens++;
      }
      async queryAsync() {
        if (failSchema) throw new Error("schema failed");
        await schemaGate;
      }
      async closeDatabase() {
        closes++;
        if (!failSchema) {
          await new Promise<void>((resolve) => {
            resolveClose = resolve;
          });
        }
      }
    },
  };

  await assert.rejects(() => db.openDb(), /schema failed/);
  assert.equal(opens, 1);
  assert.equal(closes, 1);
  assert.throws(() => db.requireDb(), /not open/i);

  failSchema = false;
  const p1 = db.openDb();
  const p2 = db.openDb();
  releaseSchema();
  await Promise.all([p1, p2]);
  assert.equal(opens, 2);

  const c1 = db.closeDb();
  const c2 = db.closeDb();
  assert.throws(() => db.requireDb(), /not open/i);
  resolveClose();
  await Promise.all([c1, c2]);
  assert.equal(closes, 2);
});
