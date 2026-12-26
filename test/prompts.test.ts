import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assembleSystemPrompt, buildCliSystemPrompt } from "../src/core/prompts/sections.ts";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

const typeStub = `export const Type = new Proxy({}, { get: () => () => ({}) });`;
const { PAPER_OVERVIEW_DESCRIPTION }: typeof import("../src/core/pdf/paper-tools.ts") =
  await bundleAndImport(
    "src/core/pdf/paper-tools.ts",
    new Map([
      ["@earendil-works/pi-ai", typeStub],
      ["../platform/config", `export const getSettings = () => ({ maxReadChars: 5000 });`],
      [
        "./paper",
        `export const getMainAttachment = async () => null; export const getPaperText = async () => ({ source: "none", totalPages: 0, pages: [], headings: [] }); export const paperMetadata = () => ({});`,
      ],
      [
        "../platform/reader-utils",
        `export const findReader = () => null; export const getCurrentPageIndex = () => null;`,
      ],
      [
        "../integrations/common",
        `export const clip = (s) => s; export const itemKeyParam = undefined; export const ok = (t, d) => ({ content: [{ type: "text", text: t }], details: d }); export const parsePages = () => []; export const resolvePaperItem = () => null; export const tool = (t) => t;`,
      ],
    ]),
  );
const { webSearchDescription }: typeof import("../src/core/integrations/web/web-tools.ts") =
  await bundleAndImport(
    "src/core/integrations/web/web-tools.ts",
    new Map([
      ["@earendil-works/pi-ai", typeStub],
      [
        "./academic",
        `export const arxivGet = async () => null; export const arxivSearch = async () => ({ entries: [], total: 0 }); export const arxivSections = async () => null; export const normalizeArxivId = (x) => x; export const scholarSearch = async () => ({ results: [], source: "" });`,
      ],
      [
        "../../platform/config",
        `export const getSettings = () => ({ searchEngine: "bing", maxReadChars: 5000 });`,
      ],
      ["./web-client", `export const tryWebMcp = async () => ({ fallback: "" });`],
      [
        "./web",
        `export const fetchPage = async () => ({ title: "", text: "", url: "" }); export const webSearch = async () => ({ results: [], engine: "" });`,
      ],
      [
        "../common",
        `export const clip = (s) => s; export const ok = (t, d) => ({ content: [{ type: "text", text: t }], details: d }); export const tool = (t) => t;`,
      ],
    ]),
  );

describe("prompts layered assembly", () => {
  it("assembles sections in canonical order with annotation update/delete rules", () => {
    const prompt = assembleSystemPrompt({
      paper: {
        itemKey: "ABCD1234",
        title: "Attention Is All You Need",
        authors: "Vaswani et al.",
        year: "2017",
        venue: "NeurIPS",
        DOI: "10.5555/3295222.3295349",
        abstract: "We propose a new simple network architecture, the Transformer.",
      },
      replyLanguage: "简体中文",
      customSystemPrompt: "优先对比训练开销。",
      today: "2026-12-22",
    });

    const iResearch = prompt.indexOf("# Research reading principles");
    const iAnnotation = prompt.indexOf("# Annotation rules");
    const iPaper = prompt.indexOf("# Current paper");
    const iOutput = prompt.indexOf("# Output format and tool collaboration");
    const iCustom = prompt.indexOf("# User instructions");

    assert.ok(iResearch > 0);
    assert.ok(iAnnotation > iResearch);
    assert.ok(iPaper > iAnnotation);
    assert.ok(iOutput > iPaper);
    assert.ok(iCustom > iOutput);
    assert.ok(
      !prompt.includes("# Tools in this environment"),
      "API prompt omits CLI note by default",
    );

    // 批注补评 vs 软删除关键规则 + 5 色锁死 / 三轴正交标签 / 密度红线
    assert.match(prompt, /call get_annotations first/);
    assert.match(prompt, /这个是不是重复了/);
    assert.match(prompt, /change_annotations/);
    assert.doesNotMatch(prompt, /or when an annotation is clearly wrong/);
    assert.match(prompt, /prefer update_annotation_comment/);
    assert.match(prompt, /delete_annotation \(soft delete to Zotero Trash, recoverable\)/);
    assert.match(prompt, /≤ 80 characters/);
    assert.match(prompt, /yellow 核心结论/);
    assert.match(prompt, /blue 背景与定义/);
    assert.match(prompt, /purple 方法与机制/);
    assert.match(prompt, /green 证据与结果/);
    assert.match(prompt, /red 缺口与局限/);
    assert.doesNotMatch(prompt, /magenta|orange|gray/);
    assert.match(prompt, /underline/i);
    assert.match(prompt, /脉络/);
    assert.match(prompt, /30–50/);
    assert.match(prompt, /15–30/);

    // 幻觉、引用与工具分工约束
    assert.match(
      prompt,
      /If a figure, number, or claim is not verified in tool output, say so explicitly instead of guessing\./,
    );
    assert.match(prompt, /Cite only URLs\/arXiv IDs actually returned by tools\./);
    assert.match(
      prompt,
      /start with paper_overview and paper_search to locate candidate passages/i,
    );
    assert.match(prompt, /Distinguish PDF total pages, actually read pages, and body coverage/);
    assert.match(prompt, /default ≤300 Chinese characters/);
    assert.match(prompt, /Never attribute independent inferences to the authors/);
    assert.doesNotMatch(prompt, /list_sessions|read_session|save_conclusion|create_zotero_note/);
    assert.doesNotMatch(prompt, /viewed with annotation_key/);

    // 论文上下文与自定义指令
    assert.match(prompt, /Zotero item_key: ABCD1234/);
    assert.match(prompt, /Year\/Venue: 2017, NeurIPS/);
    assert.match(prompt, /Reply in 简体中文/);
    assert.match(prompt, /优先对比训练开销。/);
    assert.match(prompt, /Today is 2026-12-22\./);
  });

  it("appends CLI environment note cleanly and idempotently before user instructions when built inline", () => {
    const withCli = assembleSystemPrompt({
      paper: { itemKey: "XYZ9" },
      customSystemPrompt: "Keep it brief.",
      includeCliNote: true,
      today: "2026-12-22",
    });
    const iCli = withCli.indexOf("# Tools in this environment");
    const iCustom = withCli.indexOf("# User instructions");
    assert.ok(iCli > 0 && iCustom > iCli);
    assert.match(withCli, /mcp__zotero__<name> or zotero\.<name>/);
    assert.match(withCli, /do not look for the PDF on disk/);

    const base = assembleSystemPrompt({ paper: { itemKey: "XYZ9" }, today: "2026-12-22" });
    const appended = buildCliSystemPrompt(base);
    assert.ok(
      appended.endsWith("do not look for the PDF on disk or use shell / file tools to read it."),
    );
    assert.equal(buildCliSystemPrompt(appended), appended, "must not duplicate CLI note");

    const baseWithCustom = assembleSystemPrompt({
      paper: { itemKey: "XYZ9" },
      customSystemPrompt: "Keep it brief.",
      today: "2026-12-22",
    });
    const inserted = buildCliSystemPrompt(baseWithCustom);
    assert.ok(inserted.indexOf("# Tools in this environment") > 0);
    assert.ok(
      inserted.indexOf("# Tools in this environment") < inserted.indexOf("# User instructions"),
    );
    assert.equal(
      buildCliSystemPrompt(inserted),
      inserted,
      "must stay idempotent with user instructions",
    );
  });
});

describe("tool descriptions", () => {
  it("mentions DeepSeek operators only when searchEngine is deepseek", () => {
    const deepseek = webSearchDescription("deepseek");
    assert.match(deepseek, /DeepSeek search/);
    assert.match(deepseek, /site:/);

    for (const engine of ["duckduckgo", "tavily", "brave", "searxng", undefined]) {
      const desc = webSearchDescription(engine);
      assert.doesNotMatch(desc, /DeepSeek/i);
      assert.doesNotMatch(desc, /site:/);
      assert.match(desc, /configured search engine/);
    }
  });

  it("describes paper_overview as pure raw PDF metadata without AI outline or counts", () => {
    assert.match(PAPER_OVERVIEW_DESCRIPTION, /raw PDF metadata/);
    assert.match(PAPER_OVERVIEW_DESCRIPTION, /text source/);
    assert.match(PAPER_OVERVIEW_DESCRIPTION, /page count/);
    assert.match(PAPER_OVERVIEW_DESCRIPTION, /total character count/);
    assert.match(PAPER_OVERVIEW_DESCRIPTION, /detected section headings/);
    assert.doesNotMatch(PAPER_OVERVIEW_DESCRIPTION, /outline|脉络|annotation|session/i);
  });
});
