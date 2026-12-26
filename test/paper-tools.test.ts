import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

async function loadPaperTools(paperPages: string[], annotations: any[]) {
  const stubs = new Map<string, string>([
    ["../platform/config", `export const getSettings = () => ({ maxReadChars: 5000 });`],
    [
      "../paper",
      `
      export const getAnnotations = async () => globalThis.__paperAnns;
      export const getMainAttachment = async () => null;
      export const getPaperText = async () => ({
        source: "pdf",
        totalPages: globalThis.__paperPages.length,
        pages: globalThis.__paperPages,
        headings: [],
      });
      export const paperMetadata = () => ({ title: "Demo Paper" });
      `,
    ],
    [
      "../platform/reader-utils",
      `export const findReader = () => null; export const getCurrentPageIndex = () => null;`,
    ],
    ["../store", `export const listSessionsForPaper = async () => [];`],
    ["../outline", `export const loadCachedOutline = async () => null;`],
    ["../outline-schema", `export const outlineToMarkdown = () => "";`],
    [
      "./common",
      String.raw`
      export const itemKeyParam = undefined;
      export const tool = (def) => def;
      export const ok = (text, details = {}) => ({ content: [{ type: "text", text }], details });
      export const clip = (s, n) => String(s ?? "").slice(0, n);
      export const resolvePaperItem = () => ({ libraryID: 1, key: "PAPER1" });
      export const parsePages = (spec, total) => {
        const out = new Set();
        for (const part of String(spec).split(/[,\s]+/).filter(Boolean)) {
          const m = part.match(/^(\d+)-(\d+)$/);
          if (m) {
            for (let p = Number(m[1]); p <= Math.min(total, Number(m[2])); p++) out.add(p - 1);
          } else if (/^\d+$/.test(part)) {
            const p = Number(part);
            if (p >= 1 && p <= total) out.add(p - 1);
          }
        }
        return [...out].sort((a, b) => a - b);
      };
      `,
    ],
  ]);

  const res = await esbuild.build({
    entryPoints: [path.join(root, "src/core/tools/paper-tools.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-paper-tools",
        setup(build) {
          build.onResolve({ filter: /^\.\.?\// }, (args) =>
            stubs.has(args.path) ? { path: args.path, namespace: "stub" } : null,
          );
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
            const contents = stubs.get(args.path);
            if (contents === undefined) throw new Error(`Missing stub for ${args.path}`);
            return { contents, loader: "js" };
          });
        },
      },
    ],
  });

  const g = globalThis as Record<string, unknown>;
  g["__paperPages"] = paperPages;
  g["__paperAnns"] = annotations;

  const out = res.outputFiles[0];
  assert.ok(out !== undefined);
  const mod = (await import(
    `data:text/javascript;base64,${Buffer.from(out.text).toString("base64")}`
  )) as { paperTools: (ctx: any) => any[] };

  return mod.paperTools({
    paper: { libraryID: 1, itemKey: "PAPER1" },
    sessionId: "s1",
    notify: () => {},
  });
}

describe("paper_read progressive reading reminder", () => {
  it("warns after 4 distinct pages without search, deduplicates repeats, and clears after paper_search", async () => {
    const pages = ["p1 text", "p2 text", "p3 text", "p4 target keyword", "p5 text"];
    const tools = await loadPaperTools(pages, []);
    const read = tools.find((t) => t.name === "paper_read");
    const search = tools.find((t) => t.name === "paper_search");
    assert.ok(read && search);

    // 1–3 页无提醒，重复读同一页不重复计数
    const r1 = await read.execute("1", { pages: "1" });
    assert.doesNotMatch(r1.content[0].text, /paper_search/);
    const r1Dup = await read.execute("2", { pages: "1", offset: 0 });
    assert.doesNotMatch(r1Dup.content[0].text, /paper_search/);
    const r23 = await read.execute("3", { pages: "2,3" });
    assert.doesNotMatch(r23.content[0].text, /paper_search/);

    // 读到第 4 个不同物理页触发非阻塞提醒
    const r4 = await read.execute("4", { pages: "4" });
    assert.match(r4.content[0].text, /已读取 4 个不同物理页且尚未调用 paper_search/);

    // 调用 paper_search 后解除提醒
    await search.execute("5", { query: "target" });
    const r5 = await read.execute("6", { pages: "5" });
    assert.doesNotMatch(r5.content[0].text, /尚未调用 paper_search/);
  });
});

describe("get_annotations deterministic summary header", () => {
  it("returns clean empty state when no annotations exist", async () => {
    const tools = await loadPaperTools(["p1"], []);
    const getAnns = tools.find((t) => t.name === "get_annotations");
    assert.ok(getAnns);
    const res = await getAnns.execute("1", {});
    assert.equal(res.content[0].text, "No annotations.");
  });

  it("summarizes full non-deleted set even when paginated with limit/offset", async () => {
    const anns = [
      {
        key: "A1",
        pageIndex: 0,
        page: "1",
        type: "highlight",
        color: "#ffd400",
        tags: ["方法", "AI辅助"],
        text: "Repeated quote",
        comment: "字".repeat(52),
      },
      {
        key: "A2",
        pageIndex: 1,
        page: "2",
        type: "underline",
        color: "#2ea8e5",
        tags: ["#实验事实", "脉络"],
        text: "repeated quote",
        comment: "短评",
      },
    ];
    const tools = await loadPaperTools(["p1", "p2"], anns);
    const getAnns = tools.find((t) => t.name === "get_annotations");
    assert.ok(getAnns);

    const res = await getAnns.execute("1", { limit: 1, offset: 0 });
    const text = res.content[0].text as string;
    assert.match(text, /total=2/);
    assert.match(text, /yellow=1, blue=1/);
    assert.match(text, /max=52, over50=1/);
    assert.match(text, /#实验事实, 脉络/);
    assert.match(text, /x2/);
    assert.match(text, /Continue with offset=1/);
    assert.match(text, /\[A1\]/);
    assert.doesNotMatch(text, /\[A2\]/);
  });
});
