import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCharIndex,
  buildTextIndex,
  charsText,
  detectHeadings,
  findQuote,
  findQuoteSpan,
  findUniqueMatch,
  getRangeRects,
  hasMultipleMatches,
  normalizeRect,
  pageOrder,
  searchPages,
  sliceWithHint,
  type PdfChar,
} from "../src/core/pdf/text.ts";

/** Build fake PDF chars: one char per glyph, lines split by "\n", 6pt wide glyphs. */
function makeChars(text: string): PdfChar[] {
  const chars: PdfChar[] = [];
  const lines = text.split("\n");
  lines.forEach((line, li) => {
    const y = 700 - li * 14;
    let x = 72;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === undefined) continue;
      if (c === " ") {
        const prev = chars[chars.length - 1];
        if (prev !== undefined) prev.spaceAfter = true;
        x += 3;
        continue;
      }
      chars.push({ c, u: c, rect: [x, y, x + 6, y + 10], inlineRect: [72, y - 1, 540, y + 11] });
      x += 6;
    }
    const last = chars[chars.length - 1];
    if (last !== undefined && li < lines.length - 1) last.lineBreakAfter = true;
  });
  return chars;
}

test("findQuote matches across line breaks and hyphenation", () => {
  const chars = makeChars(
    "We propose a novel atten-\ntion mechanism that scales\nlinearly with sequence length.",
  );
  const m = findQuote(chars, "a novel attention mechanism that scales linearly");
  assert.ok(m, "should match");
  const [s, e] = m;
  assert.equal(chars[s]?.c, "a");
  assert.equal(chars[e]?.c, "y");
  const rects = getRangeRects(chars, s, e);
  assert.equal(rects.length, 3, "one rect per line");
});

test("findQuote normalizes quotes, dashes and ligatures", () => {
  const chars = makeChars("the “best” result—overall ﬁne");
  assert.ok(findQuote(chars, 'the "best" result-overall fine'));
});

test("findQuote fuzzy match tolerates small differences in the middle", () => {
  const chars = makeChars(
    "Our model achieves 28.4 BLEU on the WMT 2014 English-to-German translation task",
  );
  const m = findQuote(
    chars,
    "Our model achieves 28.4 BLEU on WMT 2014 English-to-German translation task",
  );
  assert.ok(m);
});

test("findQuote returns null when absent", () => {
  const chars = makeChars("completely different content here");
  assert.equal(findQuote(chars, "transformer architecture"), null);
});

test("buildCharIndex drops whitespace", () => {
  const idx = buildCharIndex(makeChars("a b\nc"));
  assert.equal(idx.text, "abc");
  assert.deepEqual(idx.map, [0, 1, 2]);
});

test("detectHeadings finds numbered and common section titles", () => {
  const pages = [
    "Attention Is All You Need\nAbstract\nThe dominant sequence transduction models are based on complex networks.\n1 Introduction\nRecurrent neural networks have been established.",
    "3.1 Encoder and Decoder Stacks\nThe encoder is composed of a stack.\nFigure 1: The Transformer architecture.\nReferences\n[1] Ba et al.",
  ];
  const titles = detectHeadings(pages).map((h) => h.title);
  assert.ok(titles.includes("Abstract"));
  assert.ok(titles.includes("1 Introduction"));
  assert.ok(titles.includes("3.1 Encoder and Decoder Stacks"));
  assert.ok(titles.includes("References"));
  assert.ok(!titles.some((t) => t.startsWith("Figure")));
});

test("searchPages finds phrases and multi-term windows with page numbers", () => {
  const pages = [
    "intro text about attention",
    "the scaled dot-product attention computes softmax of QK",
    "unrelated",
  ];
  const hits = searchPages(pages, "dot-product attention");
  assert.equal(hits[0]?.page, 1);
  const multi = searchPages(pages, "softmax scaled");
  assert.equal(multi[0]?.page, 1);
});

test("sliceWithHint reports next offset", () => {
  const text = "a".repeat(100) + "\n" + "b".repeat(100);
  const s = sliceWithHint(text, 0, 120);
  assert.equal(s.nextOffset, 100);
  assert.ok(s.nextOffset !== null);
  const rest = sliceWithHint(text, s.nextOffset, 500);
  assert.equal(rest.nextOffset, null);
});

test("findQuoteSpan supports repeated-head fallback and option bounds", () => {
  const hay = "ourmodelachievesxxxwrongtailhereandourmodelachieves284bleuontheactualtask";
  // First "ourmodelachieves" has no matching tail within 1.6x, second does.
  const span = findQuoteSpan(hay, "our model achieves 28.4 bleu on the actual task", {
    minLength: 8,
  });
  assert.ok(span);
  assert.equal(hay.slice(span[0], span[1] + 1), "ourmodelachieves284bleuontheactualtask");
  assert.equal(findQuoteSpan(hay, "ab", { minLength: 3 }), null);
  assert.equal(findQuoteSpan("", "valid query text"), null);
  assert.equal(findQuoteSpan("foo-barbazqux", "foo-bar baz qux", { stripHyphens: true }), null);
  assert.deepEqual(
    findQuoteSpan("foobarbazqux", "foo-bar baz qux", { stripHyphens: true }),
    [0, 11],
  );
});

test("findUniqueMatch and hasMultipleMatches distinguish 0, 1, and multiple hits", () => {
  assert.equal(findUniqueMatch("alpha beta alpha", "beta"), 6);
  assert.equal(findUniqueMatch("alpha beta alpha", "alpha"), -1);
  assert.equal(findUniqueMatch("alpha beta", "gamma"), -1);
  assert.equal(findUniqueMatch("alpha beta", ""), -1);

  assert.equal(hasMultipleMatches("alpha beta alpha", "alpha"), true);
  assert.equal(hasMultipleMatches("alpha beta", "alpha"), false);
  assert.equal(hasMultipleMatches("alpha beta", "gamma"), false);
  assert.equal(hasMultipleMatches("alpha beta", ""), false);
  // Overlapping duplicates count as multiple matches
  assert.equal(hasMultipleMatches("aaa", "aa"), true);
});

test("buildTextIndex preserves UTF-16 offsets across surrogate pairs", () => {
  const text = "😀 a b";
  const idx = buildTextIndex(text);
  assert.equal(idx.text, "😀ab");
  // "😀" occupies UTF-16 code units 0 and 1
  assert.deepEqual(idx.map, [0, 3, 5]);
});

test("pageOrder expands outward from valid hint and falls back sequentially", () => {
  assert.deepEqual(pageOrder(5, 2), [2, 1, 3, 0, 4]);
  assert.deepEqual(pageOrder(4, 0), [0, 1, 2, 3]);
  assert.deepEqual(pageOrder(4, 3), [3, 2, 1, 0]);
  assert.deepEqual(pageOrder(4, -1), [0, 1, 2, 3]);
  assert.deepEqual(pageOrder(4, 9), [0, 1, 2, 3]);
  assert.deepEqual(pageOrder(4, null), [0, 1, 2, 3]);
  assert.deepEqual(pageOrder(0, 0), []);
});

test("normalizeRect orders min/max corners", () => {
  assert.deepEqual(normalizeRect([10, 40, 2, 15]), [2, 15, 10, 40]);
  assert.deepEqual(normalizeRect([1, 2, 3, 4]), [1, 2, 3, 4]);
});

test("charsText restores spacing, skips ignorable chars, and rejoins hyphenated line breaks", () => {
  const chars: PdfChar[] = [
    ...makeChars("atten-\ntion span"),
    { c: "X", u: "X", rect: [0, 0, 1, 1], ignorable: true },
  ];
  assert.equal(charsText(chars, 0, chars.length - 1), "attention span");
  // start/end 边界内不输出尾随空格
  const spaceChars = makeChars("hello world");
  assert.equal(charsText(spaceChars, 0, 4), "hello");
});
