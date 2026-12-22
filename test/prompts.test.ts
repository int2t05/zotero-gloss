import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assembleSystemPrompt,
  buildCliSystemPrompt,
} from "../src/core/prompts/sections.ts";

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
    assert.ok(!prompt.includes("# Tools in this environment"), "API prompt omits CLI note by default");

    // 批注补评 vs 软删除关键规则
    assert.match(prompt, /call get_annotations first/);
    assert.match(prompt, /prefer update_annotation_comment/);
    assert.match(prompt, /delete_annotation \(soft delete to Zotero Trash, recoverable\)/);
    assert.match(prompt, /≤ 300 characters/);
    assert.match(prompt, /≤ 5 per request/);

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
    assert.ok(appended.endsWith("do not look for the PDF on disk or use shell / file tools to read it."));
    assert.equal(buildCliSystemPrompt(appended), appended, "must not duplicate CLI note");

    const baseWithCustom = assembleSystemPrompt({
      paper: { itemKey: "XYZ9" },
      customSystemPrompt: "Keep it brief.",
      today: "2026-12-22",
    });
    const inserted = buildCliSystemPrompt(baseWithCustom);
    assert.ok(inserted.indexOf("# Tools in this environment") > 0);
    assert.ok(inserted.indexOf("# Tools in this environment") < inserted.indexOf("# User instructions"));
    assert.equal(buildCliSystemPrompt(inserted), inserted, "must stay idempotent with user instructions");
  });
});
