import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

async function bundleTools(entry: string, stubs: Map<string, string>) {
  const res = await esbuild.build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-tools",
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
  const out = res.outputFiles[0];
  assert.ok(out !== undefined);
  return import(`data:text/javascript;base64,${Buffer.from(out.text).toString("base64")}`);
}

const commonStub = String.raw`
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
`;

interface ToolContextFixture {
  paper: { libraryID: number; itemKey: string };
  sessionId: string;
  notify: () => void;
}

interface ToolResultFixture {
  content: Array<{ type: string; text: string }>;
  details?: Record<string, unknown>;
}

interface ToolFixture {
  name: string;
  description: string;
  parameters: {
    properties?: Record<string, { type?: string; minimum?: number }>;
    required?: string[];
  };
  execute: (callId: string, params: Record<string, unknown>) => Promise<ToolResultFixture>;
}

interface AnnotationFixture {
  key: string;
  pageIndex: number;
  page: string;
  type: string;
  color: string;
  tags: string[];
  text: string;
  comment: string;
}

function firstText(res: ToolResultFixture): string {
  const part = res.content[0];
  assert.ok(part !== undefined);
  return part.text;
}

async function loadPaperTools(paperPages: string[]) {
  const stubs = new Map<string, string>([
    ["../platform/config", `export const getSettings = () => ({ maxReadChars: 5000 });`],
    [
      "./paper",
      `
      export const getMainAttachment = async () => null;
      export const getPaperText = async () => ({
        source: "pdf",
        totalPages: globalThis.__paperPages.length,
        pages: globalThis.__paperPages,
        headings: [{ title: "1 Introduction", page: 0, offset: 0 }],
      });
      export const paperMetadata = () => ({ title: "Demo Paper", abstract: "Short abstract." });
      `,
    ],
    [
      "../platform/reader-utils",
      `export const findReader = () => null; export const getCurrentPageIndex = () => null;`,
    ],
    ["../integrations/common", commonStub],
  ]);

  const g = globalThis as Record<string, unknown>;
  g["__paperPages"] = paperPages;
  const mod = (await bundleTools("src/core/pdf/paper-tools.ts", stubs)) as {
    paperTools: (ctx: ToolContextFixture) => ToolFixture[];
  };
  return mod.paperTools({
    paper: { libraryID: 1, itemKey: "PAPER1" },
    sessionId: "s1",
    notify: () => {},
  });
}

async function loadAnnotationTools(annotations: AnnotationFixture[]) {
  const stubs = new Map<string, string>([
    [
      "./annotate",
      `
      export const createHighlight = async () => ({});
      export const deleteAnnotation = async () => ({});
      export const getAnnotations = async () => globalThis.__paperAnns;
      export const changeAnnotation=async()=>{}; export const updateAnnotationComment = async () => {};
      `,
    ],
    ["../pdf/paper", `export const paperTitle = () => ""; export const topLevelItem = (x) => x;`],
    ["../integrations/common", commonStub],
  ]);
  const g = globalThis as Record<string, unknown>;
  g["__paperAnns"] = annotations;
  const mod = (await bundleTools("src/core/annotation/annotation-tools.ts", stubs)) as {
    annotationTools: (ctx: ToolContextFixture) => ToolFixture[];
  };
  return mod.annotationTools({
    paper: { libraryID: 1, itemKey: "PAPER1" },
    sessionId: "s1",
    notify: () => {},
  });
}

describe("paper_overview pure raw PDF contract", () => {
  it("returns only raw PDF info without AI outline, annotation count, or session count", async () => {
    const tools = await loadPaperTools(["p1 text", "p2 text"]);
    assert.deepEqual(
      tools.map((t) => t.name),
      ["paper_overview", "paper_search", "paper_read"],
    );
    const overview = tools.find((t) => t.name === "paper_overview");
    assert.ok(overview);
    assert.equal("include_outline" in (overview.parameters.properties ?? {}), false);

    const res = await overview.execute("1", {});
    const text = firstText(res);
    assert.match(text, /title: Demo Paper/);
    assert.match(text, /abstract: Short abstract\./);
    assert.match(text, /text source: pdf, pages: 2, characters: 14/);
    assert.match(text, /1 Introduction — p\.1/);
    assert.doesNotMatch(text, /Paper outline|文章脉络|annotations:|AI chat sessions/i);
  });
});

describe("paper_read progressive reading reminder", () => {
  it("warns after 4 distinct pages without search, deduplicates repeats, and clears after paper_search", async () => {
    const pages = ["p1 text", "p2 text", "p3 text", "p4 target keyword", "p5 text"];
    const tools = await loadPaperTools(pages);
    const read = tools.find((t) => t.name === "paper_read");
    const search = tools.find((t) => t.name === "paper_search");
    assert.ok(read && search);

    // 1–3 页无提醒，重复读同一页不重复计数
    const r1 = await read.execute("1", { pages: "1" });
    assert.doesNotMatch(firstText(r1), /paper_search/);
    const r1Dup = await read.execute("2", { pages: "1", offset: 0 });
    assert.doesNotMatch(firstText(r1Dup), /paper_search/);
    const r23 = await read.execute("3", { pages: "2,3" });
    assert.doesNotMatch(firstText(r23), /paper_search/);

    // 读到第 4 个不同物理页触发非阻塞提醒
    const r4 = await read.execute("4", { pages: "4" });
    assert.match(firstText(r4), /已读取 4 个不同物理页且尚未调用 paper_search/);

    // 调用 paper_search 后解除提醒
    await search.execute("5", { query: "target" });
    const r5 = await read.execute("6", { pages: "5" });
    assert.doesNotMatch(firstText(r5), /尚未调用 paper_search/);
  });
});

describe("get_annotations deterministic summary header", () => {
  it("returns clean empty state when no annotations exist", async () => {
    const tools = await loadAnnotationTools([]);
    const getAnns = tools.find((t) => t.name === "get_annotations");
    assert.ok(getAnns);
    const res = await getAnns.execute("1", {});
    assert.equal(firstText(res), "No annotations.");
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
    const tools = await loadAnnotationTools(anns);
    const getAnns = tools.find((t) => t.name === "get_annotations");
    assert.ok(getAnns);

    const res = await getAnns.execute("1", { limit: 1, offset: 0 });
    const text = firstText(res);
    assert.match(text, /total=2/);
    assert.match(text, /yellow=1, blue=1/);
    assert.match(text, /max=52, over50=1/);
    assert.match(text, /#实验事实, 脉络/);
    assert.match(text, /x2/);
    assert.match(text, /Continue with offset=1/);
    assert.match(text, /\[A1\]/);
    assert.doesNotMatch(text, /\[A2\]/);
  });

  it("view_page_image 仅按必填 1-based page 取图且不包含 annotation_key", async () => {
    const stubs = new Map<string, string>([
      ["./paper", `export const getMainAttachment = async () => null;`],
      ["../platform/reader-utils", `export const ensureReader = async () => null;`],
      [
        "./vision",
        `
        export const describeImage = async () => "";
        export const fractionToRect = () => null;
        export const getPageView = async () => null;
        export const modelSupportsImages = () => true;
        export const renderRegion = async () => null;
        export const toImageContent = () => ({ type: "image", data: "", mimeType: "image/png" });
        `,
      ],
      ["../integrations/common", commonStub],
    ]);
    const mod = (await bundleTools("src/core/pdf/vision-tools.ts", stubs)) as {
      visionTools: (ctx: ToolContextFixture) => ToolFixture[];
    };
    const [view] = mod.visionTools({
      paper: { libraryID: 1, itemKey: "PAPER1" },
      sessionId: "s1",
      notify: () => {},
    });
    assert.ok(view);
    assert.equal(view.name, "view_page_image");
    assert.doesNotMatch(view.description, /annotation_key/);
    const props = view.parameters.properties;
    assert.ok(props);
    assert.equal(props["page"]?.type, "integer");
    assert.equal(props["page"]?.minimum, 1);
    assert.ok(view.parameters.required?.includes("page"));
    assert.equal("annotation_key" in props, false);
  });
});
