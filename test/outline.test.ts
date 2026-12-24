import { readingRole, repeatedMargins } from "../src/core/reading-role.ts";
import { readingColors } from "../src/shared/reading-colors.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractJson, normalizeOutline, outlineToMarkdown } from "../src/core/outline-schema.ts";
import {
  buildOutlineInput,
  buildOutlinePrompt,
  MIN_PAGE_CHARS,
  OUTLINE_INPUT_BUDGET,
} from "../src/core/outline-prompt.ts";
import {
  findCaptionPage,
  findQuotePage,
  PageIndex,
  parseFigureLabel,
  validateAnchors,
} from "../src/core/outline-anchor.ts";
import {
  figureRegion,
  findNormalizedQuoteRange,
  isProseLine,
  mergeClientRects,
  paragraphRange,
  splitLines,
} from "../src/core/outline-geometry.ts";
import {
  cropAnnotationBox,
  findNearestSdtBlockForPoint,
  findSdtBlockForRect,
  formulaGroups,
  getSdtBlockSourceInfo,
  mapCropSelection,
  matchReadingHeading,
  readingPageSpan,
  scoreOutlineTitleMatch,
} from "../src/core/outline-sdt-geometry.ts";
import type { PdfChar } from "../src/core/text.ts";

const pages = [
  "Abstract\nWe study robot policies.\n1 Introduction\nVision-language-action models generalize poorly to unseen objects in cluttered scenes.",
  "2 Related Work\nPrior work fine-tunes VLAs with supervised data from scripted planners.\nFigure 2: Overview of the training pipeline with PPO.",
  "4 Experiments\nTable 1: Success rates on unseen tasks.\nOurs 72.1 58.3\nReferences\n[1] A. Author. Some paper. 2020.",
];

test("extractJson handles fences and trailing commas", () => {
  assert.deepEqual(extractJson('```json\n{"a": [1, 2,],}\n```'), { a: [1, 2] });
  assert.deepEqual(extractJson('Sure! {"kind": "survey"} done'), { kind: "survey" });
  assert.throws(() => extractJson("no json here"));
});

test("buildOutlineInput adds page markers and drops references", () => {
  const refPage = pages[2];
  assert.ok(refPage !== undefined);
  const input = buildOutlineInput(pages, [
    { title: "References", page: 2, offset: refPage.indexOf("References") },
  ]);
  assert.match(input, /<<<PAGE 1>>>/);
  assert.match(input, /<<<PAGE 3>>>\n4 Experiments/);
  assert.doesNotMatch(input, /A\. Author/);
});

test("buildOutlineInput trims to budget", () => {
  const big = Array.from({ length: 10 }, () => "x".repeat(5000));
  const input = buildOutlineInput(big, [], 20000);
  assert.ok(input.length < 24000, `length ${input.length}`);
  assert.match(input, /<<<PAGE 10>>>/);
});

test("normalizeOutline orders sections, clips text, assigns ids, filters relations", () => {
  const o = normalizeOutline(
    {
      kind: "survey",
      one_line: "A survey",
      sections: [
        {
          key: "taxonomy",
          summary: "branches",
          children: [
            { id: "b1", title: "Branch one", summary: "s" },
            { id: "b1", title: "Dup id", summary: "s" },
          ],
        },
        {
          key: "scope",
          summary: "x".repeat(500),
          anchors: [{ page: 1, quote: "We study robot policies" }, { page: 99 }, null],
        },
        { key: "unknown", summary: "dropped" },
      ],
      relations: [
        { from: "b1", to: "n1", type: "improves", label: "fixes" },
        { from: "b1", to: "missing", type: "improves" },
        { from: "b1", to: "b1", type: "weird" },
      ],
    },
    3,
  );
  assert.equal(o.kind, "survey");
  assert.deepEqual(
    o.sections.map((s) => s.key),
    ["scope", "taxonomy"],
  );
  const firstSec = o.sections[0];
  const secondSec = o.sections[1];
  assert.ok(firstSec !== undefined && secondSec !== undefined);
  assert.equal(firstSec.title, "领域与范围");
  assert.ok(firstSec.summary.length <= 140);
  assert.equal(firstSec.anchors.length, 1, "out-of-range page without quote dropped");
  const ids = secondSec.children.map((c) => c.id);
  assert.equal(new Set(ids).size, 2);
  assert.equal(o.relations.length, 1);
  assert.ok(o.relations[0] !== undefined);
  assert.equal(o.relations[0].to, ids[1]);
});

test("research outlines never keep relations", () => {
  const o = normalizeOutline(
    {
      kind: "research",
      sections: [
        {
          key: "gap",
          summary: "g",
          children: [
            { id: "a", title: "A" },
            { id: "b", title: "B" },
          ],
        },
      ],
      relations: [{ from: "a", to: "b", type: "improves" }],
    },
    1,
  );
  assert.equal(o.relations.length, 0);
  assert.throws(() => normalizeOutline({ kind: "research", sections: [] }, 1));
});

test("findQuotePage corrects wrong page numbers and tolerates line breaks", () => {
  const idx = new PageIndex(pages);
  assert.equal(findQuotePage(idx, "fine-tunes VLAs with supervised data", 0), 1);
  assert.equal(findQuotePage(idx, "generalize poorly to unseen\nobjects in cluttered", 2), 0);
  assert.equal(findQuotePage(idx, "this sentence is not in the paper at all", 0), -1);
});

test("figure captions are found by label", () => {
  assert.deepEqual(parseFigureLabel("Fig. 2b"), { kind: "figure", num: "2" });
  assert.deepEqual(parseFigureLabel("Table II"), { kind: "table", num: "II" });
  assert.equal(parseFigureLabel("Section 3"), null);
  assert.deepEqual(findCaptionPage(pages, "Figure 2", 0), {
    page: 1,
    caption: "Figure 2: Overview of the training pipeline with PPO.",
  });
  assert.equal(findCaptionPage(pages, "Table 1", 0)?.page, 2);
  assert.equal(findCaptionPage(pages, "Figure 9", 0), null);
});

test("validateAnchors fixes pages and keeps page-only fallbacks", () => {
  const o = normalizeOutline(
    {
      kind: "research",
      sections: [
        {
          key: "method",
          summary: "PPO",
          anchors: [
            { page: 3, quote: "fine-tunes VLAs with supervised data from scripted planners" },
            { page: 1, figure: "Figure 2" },
            { page: 2, quote: "completely made up sentence that is nowhere" },
          ],
        },
      ],
    },
    3,
  );
  const stats = validateAnchors(o, pages);
  assert.deepEqual(stats, { total: 3, resolved: 2 });
  const firstSec = o.sections[0];
  assert.ok(firstSec !== undefined);
  const a = firstSec.anchors;
  assert.ok(a[0] !== undefined && a[1] !== undefined);
  assert.equal(a[0].page, 2);
  assert.equal(a[1].page, 2);
  assert.ok(a[1].caption);
  assert.match(a[1].caption, /^Figure 2:/);
  assert.deepEqual(a[2], { page: 2 });
  assert.match(outlineToMarkdown(o), /1 本文方法: PPO \[p\.2\]/);
});

// ---------------------------------------------------------------------------
// Geometry

/** Lines of text at given y (top of line), x from 72; 5pt glyphs, 12pt lines. */
function page(lines: { text: string; y: number; x?: number; para?: boolean }[]): PdfChar[] {
  const chars: PdfChar[] = [];
  for (const l of lines) {
    let x = l.x ?? 72;
    for (const c of l.text) {
      if (c === " ") {
        const prev = chars[chars.length - 1];
        if (prev !== undefined) prev.spaceAfter = true;
        x += 2.5;
        continue;
      }
      chars.push({ c, u: c, rect: [x, l.y - 10, x + 5, l.y] });
      x += 5;
    }
    const last = chars[chars.length - 1];
    if (last !== undefined) {
      if (l.para) last.paragraphBreakAfter = true;
      else last.lineBreakAfter = true;
    }
  }
  return chars;
}

const prose = "the quick brown fox jumps over the lazy dog and keeps running far away";

test("paragraphRange expands to paragraph breaks", () => {
  const chars = page([
    { text: "first paragraph ends here.", y: 700, para: true },
    { text: "second paragraph starts", y: 688 },
    { text: "and continues here.", y: 676, para: true },
  ]);
  const start = chars
    .map((c) => c.c)
    .join("")
    .indexOf("continues");
  const [s, e] = paragraphRange(chars, start, start + 3);
  assert.equal(chars[s]?.c, "s");
  assert.equal(chars[e]?.c, ".");
  assert.ok(chars[s - 1]?.paragraphBreakAfter);
});

test("isProseLine separates body text from figure labels", () => {
  const lines = splitLines(
    page([
      { text: prose, y: 700 },
      { text: "0.5 1.0 1.5", y: 680 },
    ]),
  );
  assert.ok(lines[0] !== undefined && lines[1] !== undefined);
  assert.equal(isProseLine(lines[0], 340), true);
  assert.equal(isProseLine(lines[1], 340), false);
});

test("figureRegion spans from caption up to the previous body paragraph", () => {
  const chars = page([
    { text: prose, y: 720 },
    { text: prose, y: 708, para: true },
    { text: "accuracy", y: 650, x: 120 },
    { text: "0.2 0.4 0.6", y: 560, x: 100 },
    {
      text: "Figure 3: Results on the benchmark suite across all tasks and seeds.",
      y: 540,
      para: true,
    },
    { text: prose, y: 520 },
  ]);
  const capStart = chars.findIndex((c, i) => c.c === "F" && chars[i + 1]?.c === "i");
  const r = figureRegion(chars, capStart, capStart + 5, "figure");
  assert.ok(r, "region");
  assert.ok(
    r[3] !== undefined && r[3] <= 698 + 0.01 && r[3] >= 690,
    `top ${r[3]} should be just below the prose line bottom (698)`,
  );
  assert.ok(
    r[1] !== undefined && r[1] <= 530 && r[1] >= 525,
    `bottom ${r[1]} should be at the caption bottom`,
  );
});

test("figureRegion for tables walks downward", () => {
  const chars = page([
    { text: prose, y: 720, para: true },
    {
      text: "Table 1: Success rates of all methods on unseen tasks and scenes.",
      y: 690,
      para: true,
    },
    { text: "Method SR", y: 670 },
    { text: "Ours 72.1", y: 655 },
    { text: "PPO 58.3", y: 640 },
    { text: prose, y: 600 },
  ]);
  const capStart = chars.findIndex((c, i) => c.c === "T" && chars[i + 1]?.c === "a");
  const r = figureRegion(chars, capStart, capStart + 5, "table");
  assert.ok(r, "region");
  assert.ok(
    r[1] !== undefined && r[1] >= 600 && r[1] <= 604,
    `bottom ${r[1]} above next prose line top (600)`,
  );
  assert.ok(r[3] !== undefined && r[3] >= 690, `top ${r[3]} includes caption`);
});

test("abstract breakdown is the first section for both kinds", () => {
  for (const kind of ["research", "survey"]) {
    const o = normalizeOutline(
      {
        kind,
        sections: [
          { key: "conclusion", summary: "c" },
          {
            key: "abstract",
            summary: "a",
            children: [
              {
                title: "背景",
                summary: "b",
                anchors: [{ page: 1, quote: "We study robot policies" }],
              },
            ],
          },
        ],
      },
      3,
    );
    const first = o.sections[0];
    assert.ok(first !== undefined);
    assert.equal(first.key, "abstract");
    assert.equal(first.title, "摘要拆解");
    assert.equal(first.children[0]?.title, "背景");
  }
});

test("parsePartialJson parses streamed prefixes", async () => {
  const { parsePartialJson } = await import("../src/core/outline-schema.ts");
  const full = JSON.stringify({
    kind: "research",
    one_line: "x",
    sections: [
      {
        key: "abstract",
        summary: "摘要",
        children: [{ id: "a1", title: "背景", summary: 'VLA "quoted" text' }],
      },
    ],
  });
  let lastSections = 0;
  for (let i = 1; i <= full.length; i++) {
    const v = parsePartialJson(full.slice(0, i));
    if (v && Array.isArray(v.sections)) {
      assert.ok(v.sections.length >= lastSections, "monotonic");
      lastSections = v.sections.length;
    }
  }
  assert.deepEqual(parsePartialJson(full), JSON.parse(full));
  assert.deepEqual(parsePartialJson('{"kind": "survey", "sections": [{"key": "scope", "summ'), {
    kind: "survey",
    sections: [{ key: "scope" }],
  });
  assert.deepEqual(parsePartialJson('```json\n{"a": "partial str'), { a: "partial str" });
  assert.equal(parsePartialJson("no json"), null);
  const o = normalizeOutline(
    parsePartialJson(
      '{"kind":"research","sections":[{"key":"gap","summary":"g"},{"key":"method","summ',
    ),
    3,
    "",
    true,
  );
  assert.deepEqual(
    o.sections.map((s) => s.key),
    ["gap", "method"],
    "a section shows as soon as its key arrives",
  );
  assert.equal(
    normalizeOutline({ kind: "research", sections: [] }, 1, "", true).sections.length,
    0,
  );
});

test("parsePartialJson can hide unfinished strings", async () => {
  const { parsePartialJson } = await import("../src/core/outline-schema.ts");
  assert.deepEqual(
    parsePartialJson('{"a": "done", "b": "half wri', { completeStringsOnly: true }),
    { a: "done" },
  );
  assert.deepEqual(
    parsePartialJson('{"sections": [{"key": "gap", "summary": "no', { completeStringsOnly: true }),
    { sections: [{ key: "gap" }] },
  );
  assert.deepEqual(parsePartialJson('{"sections": [{"ke', { completeStringsOnly: true }), {
    sections: [{}],
  });
});

test("mergeClientRects drops degenerate boxes and merges same-line spans", () => {
  const merged = mergeClientRects([
    { left: 10, top: 40, right: 10.5, bottom: 52 },
    { left: 100, top: 20, right: 180, bottom: 34 },
    { left: 178, top: 21, right: 260, bottom: 35 },
    { left: 95, top: 40, right: 210, bottom: 54 },
  ]);
  assert.deepEqual(merged, [
    { left: 100, top: 20, right: 260, bottom: 35 },
    { left: 95, top: 40, right: 210, bottom: 54 },
  ]);
});

test("findSdtBlockForRect scopes by page catalog and respects media preference", () => {
  const structure = {
    catalog: {
      pages: {
        0: { contentRange: [[0], [0]] },
        1: { contentRange: [[1], [2]] },
      },
    },
    content: [
      { type: "paragraph", anchor: { pageRects: [[0, 72, 100, 300, 220]] } },
      { type: "paragraph", anchor: { pageRects: [[1, 72, 100, 300, 220]] } },
      {
        type: "section",
        anchor: { pageRects: [[1, 72, 230, 520, 620]] },
        content: [
          { type: "paragraph", anchor: { pageRects: [[1, 72, 240, 520, 360]] } },
          { type: "figure", anchor: { pageRects: [[1, 90, 250, 500, 480]] } },
        ],
      },
    ],
  };
  assert.equal(findSdtBlockForRect(structure, 1, [95, 255, 495, 470], true), "2.1");
  assert.equal(findSdtBlockForRect(structure, 1, [80, 250, 400, 350], false), "2.0");
  assert.equal(findSdtBlockForRect(structure, 1, [10, 10, 40, 40], false), null);
});

test("findNormalizedQuoteRange returns exact UTF-16 offsets across smart quotes and whitespace", () => {
  const text =
    "Prefix — We propose “Gloss-AI”, a   fast dual-mode\noutline indexer for papers. Suffix";
  const span = findNormalizedQuoteRange(
    text,
    'We propose "Gloss-AI", a fast dual-mode outline indexer for papers.',
  );
  assert.ok(span);
  assert.equal(
    text.slice(span[0], span[1]),
    "We propose “Gloss-AI”, a   fast dual-mode\noutline indexer for papers.",
  );

  const fuzzy = findNormalizedQuoteRange(
    text,
    'We propose "Gloss-AI" with a slightly different middle part indexer for papers.',
  );
  assert.ok(fuzzy);
  assert.match(text.slice(fuzzy[0], fuzzy[1]), /^We propose.*papers\.$/s);

  assert.equal(findNormalizedQuoteRange(text, "not present"), null);
});

test("getSdtBlockSourceInfo resolves nested refPath and unions same-page rects", () => {
  const structure = {
    content: [
      { type: "paragraph", anchor: { pageRects: [[0, 70, 100, 300, 180]] } },
      {
        type: "section",
        content: [
          {
            type: "figure",
            anchor: {
              pageRects: [
                [2, 90, 200, 300, 420],
                [2, 280, 180, 500, 450],
                [3, 10, 10, 50, 50],
              ],
            },
          },
        ],
      },
    ],
  };
  assert.deepEqual(getSdtBlockSourceInfo(structure, "1.0"), {
    pageIndex: 2,
    rect: [90, 180, 500, 450],
  });
  assert.equal(getSdtBlockSourceInfo(structure, "9.9"), null);
  assert.equal(getSdtBlockSourceInfo(structure, "bad"), null);
});

test("scoreOutlineTitleMatch matches headings across numbering and punctuation", () => {
  assert.equal(scoreOutlineTitleMatch("III. Methodology", "III. Methodology"), 1.0);
  assert.ok(scoreOutlineTitleMatch("3 Methodology", "III. METHODOLOGY") >= 0.95);
  assert.ok(scoreOutlineTitleMatch("2.1 Related Work", "Related Work") >= 0.95);
  assert.equal(scoreOutlineTitleMatch("Introduction", "Experimental Results and Discussion"), 0);
});

test("findNearestSdtBlockForPoint prefers heading just below a hyperref XYZ anchor", () => {
  const structure = {
    catalog: { pages: [{ contentRange: [0, 2] }] },
    content: [
      { type: "paragraph", anchor: { pageRects: [[0, 54, 460, 290, 560]] } },
      { type: "heading", anchor: { pageRects: [[0, 54, 415, 220, 430]] } },
      { type: "paragraph", anchor: { pageRects: [[0, 318, 410, 558, 520]] } },
    ],
  };
  // LaTeX hyperref 锚点通常落在标题顶边(430)上方 ~16pt 处，即 y=446，左栏 x=54
  assert.equal(findNearestSdtBlockForPoint(structure, 0, { x: 54, y: 446 }), "1");
});

test("阅读模式按编号和关键词识别缩写，避开正文和孤立首字母", () => {
  const headings = [
    "I. Overview",
    "I",
    "V. Analysis",
    "VI. The Analysis of Graphs and Networks",
    "References",
  ].map((text, index) => ({ text, index, heading: index > 0 }));
  assert.equal(matchReadingHeading("I OVERVIEW", headings, [0, 1]), 0);
  assert.equal(matchReadingHeading("VI Analysis of Networks", headings, [2, 4]), 3);
  assert.equal(matchReadingHeading("V Analysis of Datasets", headings, [2, 4]), 2);
  assert.equal(matchReadingHeading("References", headings, [2, 4]), 4);
  assert.equal(matchReadingHeading("I", headings, [0, 1]), null);
  assert.equal(matchReadingHeading("V Results", headings, [2, 4]), null);
});

test("同页重复标题优先使用结构引用，没有引用时避免猜测", () => {
  const headings = [3, 7].map((index) => ({ index, text: "Discussion", heading: true }));
  assert.equal(matchReadingHeading("Discussion", headings, [1, 9], 7), 7);
  assert.equal(matchReadingHeading("Discussion", headings, [1, 9]), null);
  assert.equal(matchReadingHeading("Discussion", headings, [4, 9]), 7);
  assert.deepEqual(readingPageSpan([[0], [7]]), [0, 6]);
  assert.deepEqual(
    readingPageSpan([
      [3, 2],
      [7, 1],
    ]),
    [3, 7],
  );
  assert.equal(
    readingPageSpan([
      [3, 2],
      [3, 2],
    ]),
    null,
  );
});

test("出版信息与章节分类保留低置信度正文", () => {
  assert.equal(readingRole("I. Overview", 4), "section");
  assert.equal(readingRole("The authors are with the laboratory (e-mail …)", 9), "metadata");
  assert.equal(readingRole("The authors are with the laboratory", 9), "");
  assert.equal(readingRole("Authorized licensed use limited to: Example", 56), "running");
  assert.equal(readingRole("References", 20), "references");
  assert.equal(readingRole("References to this study are rare.", 20), "");
});

test("局部裁剪处理坐标翻转、旋转与越界", () => {
  const image = { left: 10, top: 10, right: 210, bottom: 110 };
  const selection = { ...image, right: 110, bottom: 35 };
  const src = [30, 40, 130, 240];
  assert.deepEqual(mapCropSelection(src, image, selection), [30, 190, 80, 240]);
  assert.deepEqual(mapCropSelection(src, image, selection, 90), [30, 40, 55, 140]);
  assert.deepEqual(mapCropSelection(src, image, selection, 180), [80, 40, 130, 90]);
  assert.deepEqual(mapCropSelection(src, image, selection, 270), [105, 140, 130, 240]);
  assert.deepEqual(mapCropSelection(src, image, { ...selection, left: 0 }), []);
});

test("语义色只读有效键并可恢复默认", () => {
  const colors = readingColors('{"blue":"#012345","red":"invalid","extra":"#123456"}');
  assert.equal(colors["blue"], "#012345");
  assert.equal(colors["red"], readingColors("")["red"]);
  assert.equal(colors["extra"], undefined);
});

test("完整脉络独立于模型摘要，包含子节点、原文、图表和关系", () => {
  const child = {
    id: "b",
    title: "细节",
    summary: "",
    children: [],
    anchors: [{ page: 2, quote: "source quote", figure: "Fig. 2", caption: "Overview" }],
  };
  const root = {
    id: "a",
    key: "method",
    title: "方法",
    summary: "",
    children: [child],
    anchors: [],
  };
  const o = {
    version: 1 as const,
    kind: "research" as const,
    oneLine: "研究",
    sections: [root],
    relations: [{ from: "a", to: "b", type: "improves" as const }],
    model: "",
    created: 0,
  };
  assert.doesNotMatch(outlineToMarkdown(o), /source quote/);
  assert.match(outlineToMarkdown(o, true), /p\.2 Fig\. 2 · Overview · source quote[\s\S]*方法 →/);
  assert.doesNotMatch(outlineToMarkdown(o, true, child), /方法/);
});

test("行内公式合并同栏重叠正文，避免重复裁到半行文字", () => {
  const make = (type: string, rect: number[], page = 0) => ({
    type,
    anchor: { pageRects: [[page, ...rect]] },
  });
  const content = [
    make("math", [35, 110, 95, 160]),
    make("paragraph", [10, 100, 100, 140]),
    make("math", [40, 80, 75, 97]),
    make("math", [46, 60, 92, 75]),
    make("math", [12, 40, 58, 49]),
    make("paragraph", [10, 36, 100, 97]),
    make("math", [160, 10, 210, 50]),
    make("math", [160, 10, 210, 50], 1),
  ];
  assert.deepEqual(formulaGroups(content), [
    { first: 0, last: 1, pageIndex: 0, rect: [9, 99, 101, 161] },
    { first: 2, last: 5, pageIndex: 0, rect: [9, 35, 101, 98] },
  ]);
});

test("独立公式、跨页段落和坐标不完整的公式保留原始显示", () => {
  const math = { type: "math", anchor: { pageRects: [[0, 20, 1, 30, 15]] } };
  assert.deepEqual(formulaGroups([math, { ...math, nextPart: [2] }, { type: "math" }, math]), []);
});

test("独立解读随原文校正页码并保留在完整导出中", () => {
  const quote = "Each agent exchanges local information with its neighbors.";
  const comment = "局部交流让每个节点无需保存全局状态。";
  const outline = normalizeOutline(
    {
      kind: "research",
      sections: [{ key: "method", summary: "局部协作", anchors: [{ page: 2, quote, comment }] }],
    },
    2,
  );
  validateAnchors(outline, [quote, "Other results"]);
  assert.deepEqual(outline.sections[0]?.anchors[0], { page: 1, quote, comment });
  assert.ok(outlineToMarkdown(outline, true).includes(comment));
});

test("阅读模式图片批注在旋转和缩放后可从 PDF 坐标还原", () => {
  const source = [12, 18, 312, 218];
  const image = { left: 10, top: 35, right: 610, bottom: 435 };
  const box = { left: 160, top: 135, right: 310, bottom: 335 };
  for (const angle of [0, 90, 180, 270]) {
    const rect = mapCropSelection(source, image, box, angle);
    assert.deepEqual(cropAnnotationBox(source, rect, angle), {
      left: 0.25,
      top: 0.25,
      right: 0.5,
      bottom: 0.75,
    });
  }
  assert.equal(cropAnnotationBox(source, [0, 18, 312, 218]), null);
});

test("章节同名只用层级和相邻引用破平，保留有效原生引用", () => {
  const headings = [
    { text: "Discussion", index: 3, heading: true, depth: 2 },
    { text: "Discussion", index: 8, heading: true, depth: 1 },
  ];
  assert.equal(matchReadingHeading("Discussion", headings, null, undefined, { depth: 1 }), 8);
  assert.equal(
    matchReadingHeading("Discussion", headings, null, undefined, { after: 1, before: 5 }),
    3,
  );
  assert.equal(matchReadingHeading("Discussion", headings, null, 3, { depth: 1 }), 3);
});

test("按页边和重复页数识别页眉，不误折正文和少量重复标题", () => {
  const blocks = [0, 1, 2, 3].map((index) => ({ index, text: "Journal " + (index + 1) }));
  const structure = {
    content: blocks.map(({ index }) => ({
      anchor: { pageRects: [[index, 0, index === 3 ? 320 : 765, 380, 780]] },
    })),
    catalog: { pages: blocks.map(() => ({ viewRect: [0, 0, 600, 800] })) },
  };
  assert.deepEqual([...repeatedMargins(blocks, structure)], [0, 1, 2]);
  assert.equal(repeatedMargins(blocks.slice(0, 2), structure).size, 0);
  assert.equal(readingRole("收稿日期：2024 年 5 月", 3), "metadata");
  assert.equal(readingRole("收稿日期会影响分析结果", 3), "");
});

test("长文限制包含页码、短页和省略标记，保留最后一页的结论", () => {
  const pages = Array.from(
    { length: 100 },
    (_, i) => "Start " + i + " " + "a".repeat(i % 2 ? 8000 : 180) + " end " + i,
  );
  for (const budget of [200, 2200, 20000]) {
    const input = buildOutlineInput(pages, [], budget);
    assert.ok(input.length <= budget);
    assert.match(input, /<<<PAGE 1>>>/);
    assert.match(input, /<<<PAGE 100>>>/);
    assert.match(input, /end 99$/);
  }
});

test("超长论文按保底字符数抽页，保留首页、参考文献前两页并维持单页完整性", () => {
  assert.equal(OUTLINE_INPUT_BUDGET, 70_000);
  const body = Array.from(
    { length: 120 },
    (_, i) => `Page ${i + 1} content. ` + "word ".repeat(600),
  );
  const withRefs = [...body, "References\n[1] Doe et al. 2024.\n[2] Smith et al. 2025."];
  const budget = 12_000;
  const input = buildOutlineInput(withRefs, [], budget);
  assert.ok(input.length <= budget);
  // 应保留首页与参考文献前 2 页（第 119、120 页），并排除参考文献页（第 121 页）
  assert.match(input, /<<<PAGE 1>>>/);
  assert.match(input, /<<<PAGE 119>>>/);
  assert.match(input, /<<<PAGE 120>>>/);
  assert.doesNotMatch(input, /<<<PAGE 121>>>/);
  assert.doesNotMatch(input, /Doe et al\. 2024/);
  const matchedPages = input.match(/<<<PAGE \d+>>>/g) ?? [];
  assert.equal(matchedPages.length, Math.floor(budget / MIN_PAGE_CHARS));
  // 抽出的每页内容应保留接近保底字符数的长度，避免被切碎
  const sections = input.split(/\n\n(?=<<<PAGE )/);
  for (const sec of sections) {
    const content = sec.replace(/^<<<PAGE \d+>>>\n/, "");
    assert.ok(content.length >= MIN_PAGE_CHARS - 80, `page too short: ${content.length}`);
  }
});

test("headings 未命中时按行首兜底检测参考文献，且不误伤正文句子", () => {
  const sample = [
    "Abstract\nWe introduce a benchmark.",
    "2 Method\nReferences to prior work are discussed in the appendix.",
    "3 Conclusion\nOur method improves accuracy.\n7. References\n[1] A. Researcher. 2023.",
    "[2] B. Researcher. 2024.",
  ];
  const input = buildOutlineInput(sample, []);
  assert.match(input, /References to prior work are discussed/);
  assert.match(input, /Our method improves accuracy\./);
  assert.doesNotMatch(input, /A\. Researcher\. 2023/);
  assert.doesNotMatch(input, /<<<PAGE 4>>>/);
});

test("脉络提示词显式禁止在 title/quote 中使用 LaTeX", () => {
  const prompt = buildOutlinePrompt({
    title: "Test",
    language: "简体中文",
    text: "<<<PAGE 1>>>\nBody",
  });
  assert.ok(
    prompt.includes(
      "No LaTeX ($...$ or \\cmd) in title or quote; use plain text/Unicode in summary.",
    ),
  );
});

test("normalizeOutline preserves sectionRef and validates evidenceType", () => {
  const o = normalizeOutline(
    {
      kind: "research",
      sections: [
        {
          key: "method",
          summary: "核心机制",
          sectionRef: "  IV.A  ",
          evidenceType: "实验事实",
          children: [
            {
              id: "m1",
              title: "子模块",
              summary: "说明",
              sectionRef: "   ",
              evidenceType: "无效标签",
            },
          ],
        },
      ],
    },
    3,
  );
  const sec = o.sections[0];
  assert.ok(sec);
  assert.equal(sec.sectionRef, "IV.A");
  assert.equal(sec.evidenceType, "实验事实");
  assert.equal(sec.children[0]?.sectionRef, undefined);
  assert.equal(sec.children[0]?.evidenceType, undefined);
});

test("normalizeOutline accepts 6 methodology relations and rejects removed contrasts", () => {
  const o = normalizeOutline(
    {
      kind: "survey",
      sections: [
        {
          key: "taxonomy",
          summary: "分类",
          children: [
            { id: "a", title: "A" },
            { id: "b", title: "B" },
            { id: "c", title: "C" },
            { id: "d", title: "D" },
          ],
        },
      ],
      relations: [
        { from: "a", to: "b", type: "evolves", label: "算力驱动" },
        { from: "a", to: "c", type: "improves", label: "降低方差" },
        { from: "b", to: "c", type: "combines", label: "联合建模" },
        { from: "b", to: "d", type: "complements", label: "双向范式" },
        { from: "c", to: "d", type: "tradeoffs", label: "静态与动态" },
        { from: "d", to: "a", type: "addresses", label: "缓解冷启动" },
        { from: "a", to: "d", type: "contrasts", label: "旧对立" },
        { from: "b", to: "a", type: "unknown_rel", label: "非法" },
      ],
    },
    3,
  );
  assert.deepEqual(
    o.relations.map((r) => r.type),
    ["evolves", "improves", "combines", "complements", "tradeoffs", "addresses"],
  );
  const md = outlineToMarkdown(o);
  assert.match(md, /演进: 算力驱动/);
  assert.match(md, /互补: 双向范式/);
  assert.match(md, /权衡: 静态与动态/);
  assert.match(md, /应对: 缓解冷启动/);
  assert.doesNotMatch(md, /对立|旧对立|非法/);
});

test("normalizeOutline validates surveyAudit and caps readingList at 8", () => {
  const o = normalizeOutline(
    {
      kind: "survey",
      sections: [{ key: "scope", summary: "范围" }],
      surveyAudit: {
        reviewType: "systematic",
        searchScope: " 2019-2025 IEEE/ACM ",
        biasNote: " 作者自引比例偏高 ",
      },
      readingList: [
        { citation: "Paper 1 (2020)", reason: "奠基", priority: "high" },
        { citation: "   ", reason: "空引用", priority: "high" },
        { citation: "Paper X", reason: "   ", priority: "low" },
        { citation: "Paper Y", reason: "非法优先级", priority: "urgent" },
        ...Array.from({ length: 10 }, (_, i) => ({
          citation: `Paper ${i + 2}`,
          reason: `理由 ${i + 2}`,
          priority: i % 2 === 0 ? "medium" : "low",
        })),
      ],
    },
    3,
  );
  assert.deepEqual(o.surveyAudit, {
    reviewType: "systematic",
    searchScope: "2019-2025 IEEE/ACM",
    biasNote: "作者自引比例偏高",
  });
  assert.equal(o.readingList?.length, 8);
  assert.equal(o.readingList?.[0]?.citation, "Paper 1 (2020)");
  assert.equal(o.readingList?.[7]?.citation, "Paper 8");

  const badAudit = normalizeOutline(
    {
      kind: "survey",
      sections: [{ key: "scope", summary: "范围" }],
      surveyAudit: { reviewType: "casual", searchScope: "x", biasNote: "y" },
      readingList: [],
    },
    3,
  );
  assert.equal(badAudit.surveyAudit, undefined);
  assert.equal(badAudit.readingList, undefined);
});

test("normalizeOutline validates readingCheck for research papers only", () => {
  const research = normalizeOutline(
    {
      kind: "research",
      sections: [{ key: "method", summary: "方法" }],
      readingCheck: {
        fiveC: {
          category: " 控制理论 ",
          context: "   ",
          correctness: "证明完整",
          contributions: "",
          clarity: "图表清晰",
        },
        sixQuestions: [" Q1? ", "", "Q2?", "Q3?", "Q4?", "Q5?", "Q6?", "Q7?"],
      },
      surveyAudit: { reviewType: "narrative", searchScope: "ignored", biasNote: "ignored" },
    },
    3,
  );
  assert.deepEqual(research.readingCheck, {
    fiveC: { category: "控制理论", correctness: "证明完整", clarity: "图表清晰" },
    sixQuestions: ["Q1?", "Q2?", "Q3?", "Q4?", "Q5?", "Q6?"],
  });
  assert.equal(research.surveyAudit, undefined);

  const survey = normalizeOutline(
    {
      kind: "survey",
      sections: [{ key: "scope", summary: "范围" }],
      readingCheck: { fiveC: { category: "ignored" }, sixQuestions: ["ignored"] },
    },
    3,
  );
  assert.equal(survey.readingCheck, undefined);
});

test("outlineToMarkdown renders sectionRef, evidenceType, surveyAudit, readingList, readingCheck", () => {
  const survey = normalizeOutline(
    {
      kind: "survey",
      one_line: "综述概览",
      sections: [
        {
          key: "scope",
          summary: "边界界定",
          sectionRef: "II.A",
          evidenceType: "作者原文",
          anchors: [{ page: 1 }],
        },
      ],
      surveyAudit: {
        reviewType: "systematic",
        searchScope: "2020-2025",
        biasNote: "自引较少",
      },
      readingList: [{ citation: "Vaswani 2017", reason: "基础架构", priority: "high" }],
    },
    3,
  );
  const surveyMd = outlineToMarkdown(survey);
  assert.match(surveyMd, /§II\.A/);
  assert.match(surveyMd, /\[作者原文\]/);
  assert.match(surveyMd, /systematic/);
  assert.match(surveyMd, /2020-2025/);
  assert.match(surveyMd, /自引较少/);
  assert.match(surveyMd, /Vaswani 2017/);
  assert.match(surveyMd, /基础架构/);

  const research = normalizeOutline(
    {
      kind: "research",
      one_line: "研究概览",
      sections: [
        { key: "method", summary: "提出新算法", sectionRef: "III.B", evidenceType: "实验事实" },
      ],
      readingCheck: {
        fiveC: { category: "强化学习", correctness: "基线充分" },
        sixQuestions: ["假设是否成立？"],
      },
    },
    3,
  );
  const researchMd = outlineToMarkdown(research);
  assert.match(researchMd, /§III\.B/);
  assert.match(researchMd, /\[实验事实\]/);
  assert.match(researchMd, /强化学习/);
  assert.match(researchMd, /基线充分/);
  assert.match(researchMd, /假设是否成立？/);
});

test("buildOutlinePrompt includes methodology checks and removes contrasts", () => {
  const prompt = buildOutlinePrompt({
    title: "Survey Test",
    language: "简体中文",
    text: "<<<PAGE 1>>>\nBody",
  });
  assert.doesNotMatch(prompt, /"contrasts"|contrasts/);
  for (const token of [
    "evolves",
    "improves",
    "combines",
    "complements",
    "tradeoffs",
    "addresses",
    "5C",
    "Fernandez",
    "集邮",
    "Pautasso",
    "Rule 9",
    "surveyAudit",
    "readingList",
    "readingCheck",
    "sixQuestions",
    "sectionRef",
    "evidenceType",
    "作者原文",
    "实验事实",
    "我的推断",
    "待核实",
  ]) {
    assert.ok(prompt.includes(token), `prompt missing ${token}`);
  }
  assert.match(prompt, /Do not truncate figure captions/i);
  assert.match(prompt, /Avoid repeating an abstract quote in the body/i);
});
