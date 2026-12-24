import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_TAGS,
  buildOrthogonalTags,
  colorRoles,
  EVIDENCE_TAGS,
  formatColorRoleGuide,
  normalizeTag,
  readingColors,
  ROLE_COLORS,
  SECTION_COLORS,
  ZOTERO_COLORS,
} from "../src/shared/reading-colors.ts";

describe("five-color locked palette", () => {
  it("keeps only the 5 locked semantic colors and excludes magenta/orange/gray", () => {
    assert.deepEqual(Object.keys(ZOTERO_COLORS).sort(), [
      "blue",
      "green",
      "purple",
      "red",
      "yellow",
    ]);
    assert.deepEqual(colorRoles, {
      yellow: "核心结论",
      blue: "背景与定义",
      purple: "方法与机制",
      green: "证据与结果",
      red: "缺口与局限",
    });
    assert.equal("magenta" in ZOTERO_COLORS, false);
    assert.equal("orange" in ZOTERO_COLORS, false);
    assert.equal("gray" in ZOTERO_COLORS, false);
  });

  it("ignores legacy magenta/orange/gray overrides in readingColors", () => {
    const parsed = readingColors(
      JSON.stringify({
        yellow: "#111111",
        magenta: "#222222",
        orange: "#333333",
        gray: "#444444",
        extra: "#555555",
      }),
    );
    assert.deepEqual(Object.keys(parsed).sort(), ["blue", "green", "purple", "red", "yellow"]);
    assert.equal(parsed["yellow"], "#111111");
    assert.equal(parsed["magenta"], undefined);
    assert.equal(parsed["orange"], undefined);
    assert.equal(parsed["gray"], undefined);
  });

  it("maps every section and role color onto the 5 locked colors", () => {
    const valid = new Set(Object.keys(ZOTERO_COLORS));
    for (const [k, v] of Object.entries(SECTION_COLORS)) {
      assert.ok(valid.has(v), `SECTION_COLORS.${k} -> ${v}`);
    }
    for (const [k, v] of Object.entries(ROLE_COLORS)) {
      assert.ok(valid.has(v), `ROLE_COLORS.${k} -> ${v}`);
    }
    assert.equal(SECTION_COLORS["conclusion"], "yellow");
    assert.equal(SECTION_COLORS["results"], "green");
    assert.equal(SECTION_COLORS["experiment"], "green");
    assert.equal(SECTION_COLORS["method"], "purple");
    assert.equal(SECTION_COLORS["background"], "blue");
    assert.equal(SECTION_COLORS["gap"], "red");
  });

  it("formats the 5-color role guide consistently for prompts and tool schemas", () => {
    assert.equal(
      formatColorRoleGuide(", "),
      "yellow 核心结论, blue 背景与定义, purple 方法与机制, green 证据与结果, red 缺口与局限",
    );
    assert.equal(
      formatColorRoleGuide(" | ", (c, r) => `${c} (${r})`),
      "yellow (核心结论) | blue (背景与定义) | purple (方法与机制) | green (证据与结果) | red (缺口与局限)",
    );
  });
});

describe("orthogonal tags helpers", () => {
  it("exports canonical evidence and action tag vocabularies", () => {
    assert.deepEqual(EVIDENCE_TAGS, ["作者原文", "实验事实", "我的推断", "待核实"]);
    assert.deepEqual(ACTION_TAGS, ["追原文献", "术语", "可复用", "AI辅助"]);
  });

  it("normalizes tags by trimming whitespace and stripping leading #", () => {
    assert.equal(normalizeTag(" #实验事实 "), "实验事实");
    assert.equal(normalizeTag("###AI辅助"), "AI辅助");
    assert.equal(normalizeTag("  #  术语 "), "术语");
    assert.equal(normalizeTag("   "), "");
  });

  it("builds deduplicated orthogonal tags without color-synonym or 脉络 tags", () => {
    const tags = buildOrthogonalTags({
      section: "#方法与机制阶段",
      evidence: "#实验事实",
      actions: [" #可复用 ", "实验事实", ""],
      extra: ["  ###追原文献", "方法与机制阶段"],
      includeAiTag: " #AI辅助 ",
    });
    assert.deepEqual(tags, ["方法与机制阶段", "实验事实", "可复用", "追原文献", "AI辅助"]);
    assert.equal(tags.includes("脉络"), false);
  });
});
