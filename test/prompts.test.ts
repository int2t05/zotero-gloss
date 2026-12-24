import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assembleSystemPrompt, buildCliSystemPrompt } from "../src/core/prompts/sections.ts";
import {
  PAPER_OVERVIEW_DESCRIPTION,
  webSearchDescription,
} from "../src/core/tools/tool-descriptions.ts";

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

  it("clarifies that paper_overview outline is AI-generated rather than PDF TOC", () => {
    assert.match(PAPER_OVERVIEW_DESCRIPTION, /AI-generated reference summary/);
    assert.match(PAPER_OVERVIEW_DESCRIPTION, /not the PDF's original table of contents/i);
  });
});
