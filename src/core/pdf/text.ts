/**
 * Pure text helpers (no Zotero dependencies) for progressive disclosure of
 * paper text and for locating quotes inside PDF character streams.
 */

export interface Heading {
  title: string;
  page: number; // 0-based page index
  offset: number; // char offset within the page text
}

const COMMON_SECTIONS =
  /^(abstract|introduction|background|related works?|preliminar(y|ies)|methods?|methodology|approach|model|experiments?|experimental (setup|results)|evaluation|results?( and discussion)?|discussion|analysis|limitations?|future work|conclusions?( and future work)?|summary|acknowledg(e)?ments?|references|bibliography|appendix|appendices|supplementary( material)?|摘要|引言|绪论|相关工作|方法|实验|结果|讨论|结论|参考文献|致谢|附录)\b/i;

const NUMBERED =
  /^((\d{1,2}(\.\d{1,2}){0,3})\.?|[IVXLC]{1,6}\.|[A-H](\.\d{1,2})*\.?)\s+\p{Lu}[^\n]{1,90}$/u;

/** Heuristic section heading detection over per-page text (paragraphs separated by \n). */
export function detectHeadings(pages: string[]): Heading[] {
  const out: Heading[] = [];
  pages.forEach((text, page) => {
    let offset = 0;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      const start = offset + raw.indexOf(line);
      offset += raw.length + 1;
      const markdown = /^#{1,6}\s+(.{1,160})$/.exec(line);
      if (markdown?.[1]) {
        out.push({ title: markdown[1], page, offset: start });
        continue;
      }
      if (line.length < 3 || line.length > 100) continue;
      if (/[.:;,]$/.test(line) && !/^\d/.test(line)) continue;
      const words = line.split(/\s+/).length;
      if (words > 14) continue;
      if (
        NUMBERED.test(line) &&
        !/\d{3,}/.test(line.replace(/^\S+\s+/, "")) &&
        !/\bet al\b|=|%/.test(line)
      ) {
        // Avoid figure / table captions and numbered list items with long sentences
        if (/^(fig(ure)?|table|eq)/i.test(line.replace(/^\S+\s+/, ""))) continue;
        out.push({ title: line, page, offset: start });
      } else if (COMMON_SECTIONS.test(line) && words <= 6) {
        out.push({ title: line, page, offset: start });
      }
    }
  });
  // Drop duplicates that appear many times (running headers)
  const counts = new Map<string, number>();
  for (const h of out)
    counts.set(h.title.toLowerCase(), (counts.get(h.title.toLowerCase()) || 0) + 1);
  return out.filter((h) => (counts.get(h.title.toLowerCase()) || 0) <= 2);
}

export interface Snippet {
  page: number;
  offset: number;
  text: string;
}

/** Keyword / phrase search with context snippets. */
export function searchPages(
  pages: string[],
  query: string,
  maxResults = 8,
  context = 220,
): Snippet[] {
  const q = query.trim();
  if (!q) return [];
  const results: Snippet[] = [];
  const lowerPages = pages.map((p) => p.toLowerCase());
  const seen = new Set<string>();
  const push = (page: number, idx: number, len: number) => {
    const key = `${page}:${Math.floor(idx / (context * 2))}`;
    if (seen.has(key)) return;
    seen.add(key);
    const pageText = pages[page];
    if (pageText === undefined) return;
    const s = Math.max(0, idx - context);
    const e = Math.min(pageText.length, idx + len + context);
    results.push({
      page,
      offset: idx,
      text:
        (s > 0 ? "…" : "") +
        pageText.slice(s, e).replace(/\s+/g, " ").trim() +
        (e < pageText.length ? "…" : ""),
    });
  };
  // 1. exact phrase
  const phrase = q.toLowerCase();
  for (let p = 0; p < pages.length && results.length < maxResults; p++) {
    const lp = lowerPages[p];
    if (lp === undefined) continue;
    let idx = lp.indexOf(phrase);
    while (idx !== -1 && results.length < maxResults) {
      push(p, idx, phrase.length);
      idx = lp.indexOf(phrase, idx + phrase.length);
    }
  }
  if (results.length >= maxResults) return results;
  // 2. all terms within a window, scored by number of distinct terms
  const terms = Array.from(new Set(phrase.split(/[\s,;，；、]+/).filter((t) => t.length >= 2)));
  if (terms.length < 2) return results;
  const candidates: { page: number; idx: number; score: number }[] = [];
  for (let p = 0; p < pages.length; p++) {
    const lp = lowerPages[p];
    if (lp === undefined) continue;
    for (const t of terms) {
      let idx = lp.indexOf(t);
      while (idx !== -1) {
        const win = lp.slice(Math.max(0, idx - 300), idx + 300);
        const score = terms.reduce((n, tt) => n + (win.includes(tt) ? 1 : 0), 0);
        if (score >= Math.min(2, terms.length)) candidates.push({ page: p, idx, score });
        idx = lp.indexOf(t, idx + t.length);
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.page - b.page || a.idx - b.idx);
  for (const c of candidates) {
    if (results.length >= maxResults) break;
    push(c.page, c.idx, 0);
  }
  return results;
}

/** Truncate with a hint about how to continue. */
export function sliceWithHint(
  text: string,
  offset: number,
  maxChars: number,
): { text: string; nextOffset: number | null; total: number } {
  const total = text.length;
  const start = Math.max(0, Math.min(offset, total));
  let end = Math.min(total, start + maxChars);
  // try not to cut mid-sentence
  if (end < total) {
    const cut = text.lastIndexOf("\n", end);
    if (cut > start + maxChars * 0.7) end = cut;
  }
  return { text: text.slice(start, end), nextOffset: end < total ? end : null, total };
}

// ---------------------------------------------------------------------------
// Quote matching against PDF characters

export interface PdfChar {
  u?: string;
  c?: string;
  rect: number[];
  inlineRect?: number[];
  rotation?: number;
  spaceAfter?: boolean;
  lineBreakAfter?: boolean;
  paragraphBreakAfter?: boolean;
  ignorable?: boolean;
}

const QUOTE_MAP: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "′": "'",
  "″": '"',
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "–": "-",
  "—": "-",
  "−": "-",
  "­": "",
};

/** Normalize a single string fragment for fuzzy comparison. Whitespace is dropped entirely. */
export function normalizeForMatch(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFKC").toLowerCase()) {
    const m = QUOTE_MAP[ch];
    const c = m !== undefined ? m : ch;
    if (!c || /\s/.test(c)) continue;
    out += c;
  }
  return out;
}

export interface NormalizedIndex {
  text: string;
  map: number[];
}

export interface QuoteMatchOptions {
  /** 最小规范化查询长度，默认 3。 */
  minLength?: number;
  /** 模糊匹配的首尾锚点比例候选，按顺序尝试；传 [] 可禁用模糊匹配。 */
  anchorFractions?: number[];
  /** 首尾锚点最小长度，默认 8。 */
  minAnchor?: number;
  /** 模糊匹配允许的最大跨度倍率（相对查询长度），默认 1.6。 */
  maxSpanRatio?: number;
  /** 额外移除的字符（如校验页码时忽略所有连字符）。 */
  stripHyphens?: boolean;
}

/** 清理用于引用匹配的查询串（NFKC/小写/去空白/去省略号，可选去连字符）。 */
export function normalizeQuoteQuery(quote: string, stripHyphens = false): string {
  const q = normalizeForMatch(quote).replace(/…|\.\.\./g, "");
  return stripHyphens ? q.replace(/-/g, "") : q;
}

/** 判断规范化查询在文本中是否唯一出现（精确匹配且仅出现一次），返回位置或 -1。 */
export function findUniqueMatch(haystack: string, query: string): number {
  if (!query) return -1;
  const pos = haystack.indexOf(query);
  if (pos === -1) return -1;
  return haystack.indexOf(query, pos + 1) === -1 ? pos : -1;
}

/** 判断规范化查询在文本中是否出现多次（用于标注歧义）。 */
export function hasMultipleMatches(haystack: string, query: string): boolean {
  if (!query) return false;
  const pos = haystack.indexOf(query);
  return pos !== -1 && haystack.indexOf(query, pos + 1) !== -1;
}

/** 在规范化字符串中定位引文，返回 [startPos, endPosInclusive] 或 null。 */
export function findQuoteSpan(
  haystack: string,
  quote: string,
  opts: QuoteMatchOptions = {},
): [number, number] | null {
  const q = normalizeQuoteQuery(quote, opts.stripHyphens);
  const minLength = opts.minLength ?? 3;
  if (q.length < minLength || !haystack) return null;
  const pos = haystack.indexOf(q);
  if (pos !== -1) return [pos, pos + q.length - 1];
  const fractions = opts.anchorFractions ?? [0.4, 0.25];
  const minAnchor = opts.minAnchor ?? 8;
  const maxSpanRatio = opts.maxSpanRatio ?? 1.6;
  for (const frac of fractions) {
    const n = Math.max(minAnchor, Math.floor(q.length * frac));
    if (n >= q.length) continue;
    const head = q.slice(0, n);
    const tail = q.slice(-n);
    let h = haystack.indexOf(head);
    while (h !== -1) {
      const t = haystack.indexOf(tail, h + n);
      if (t !== -1 && t + n - h <= q.length * maxSpanRatio) {
        return [h, t + n - 1];
      }
      h = haystack.indexOf(head, h + 1);
    }
  }
  return null;
}

/** 从普通字符串构建规范化索引，map 记录每个规范化字符对应的 UTF-16 起始偏移。 */
export function buildTextIndex(text: string): NormalizedIndex {
  let norm = "";
  const map: number[] = [];
  let i = 0;
  for (const ch of text) {
    const n = normalizeForMatch(ch);
    for (const c of n) {
      norm += c;
      map.push(i);
    }
    i += ch.length;
  }
  return { text: norm, map };
}

/** 从 hint 页开始向两侧扩散的页码搜索顺序（0-based）。hint 无效时按顺序遍历。 */
export function pageOrder(count: number, hint: number | null): number[] {
  const order: number[] = [];
  if (count <= 0) return order;
  if (hint !== null && hint >= 0 && hint < count) {
    order.push(hint);
    for (let d = 1; d < count; d++) {
      if (hint - d >= 0) order.push(hint - d);
      if (hint + d < count) order.push(hint + d);
    }
  } else {
    for (let i = 0; i < count; i++) order.push(i);
  }
  return order;
}

/**
 * Build a whitespace-free normalized string from chars with a mapping from
 * each normalized position back to the char index. Line-end hyphens are dropped.
 */
export function buildCharIndex(chars: PdfChar[]): NormalizedIndex {
  let text = "";
  const map: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (!ch || ch.ignorable) continue;
    const raw = ch.u ?? ch.c ?? "";
    if (ch.lineBreakAfter && /^[-­‐‑]$/.test(raw)) continue; // hyphenation
    const n = normalizeForMatch(raw);
    for (const c of n) {
      text += c;
      map.push(i);
    }
  }
  return { text, map };
}

/** Find a quote in chars; returns [startCharIndex, endCharIndex] (inclusive) or null. */
export function findQuote(
  chars: PdfChar[],
  quote: string,
  index?: NormalizedIndex,
): [number, number] | null {
  const idx = index || buildCharIndex(chars);
  const span = findQuoteSpan(idx.text, quote);
  if (!span) return null;
  const start = idx.map[span[0]];
  const end = idx.map[span[1]];
  return start !== undefined && end !== undefined ? [start, end] : null;
}

/** 规范化矩形坐标为 [minX, minY, maxX, maxY]。 */
export function normalizeRect(r: number[]): [number, number, number, number] {
  const x1 = r[0] ?? 0;
  const y1 = r[1] ?? 0;
  const x2 = r[2] ?? 0;
  const y2 = r[3] ?? 0;
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

/** Port of Zotero reader's getRangeRects: one rect per line. */
export function getRangeRects(
  chars: PdfChar[],
  start: number,
  end: number,
): [number, number, number, number][] {
  const rects: [number, number, number, number][] = [];
  let s = start;
  for (let i = start; i <= end; i++) {
    const ch = chars[i];
    if (!ch || !(ch.lineBreakAfter || i === end)) continue;
    const first = chars[s];
    if (!first) continue;
    const firstRect = normalizeRect(first.rect);
    const lastRect = normalizeRect(ch.rect);
    const inline = normalizeRect(first.inlineRect || first.rect);
    const rot = first.rotation ?? 0;
    const rect: [number, number, number, number] =
      rot === 90 || rot === 270
        ? [inline[0], firstRect[1], inline[2], lastRect[3]]
        : [firstRect[0], inline[1], lastRect[2], inline[3]];
    const r = (v: number) => Math.round(v * 1000) / 1000;
    rects.push([r(rect[0]), r(rect[1]), r(rect[2]), r(rect[3])]);
    s = i + 1;
  }
  return rects;
}

/** 将 PDF 字符区间还原为可读文本（跳过可忽略字符，合并行末软连字符）。 */
export function charsText(chars: PdfChar[], start: number, end: number): string {
  let s = "";
  for (let i = start; i <= end; i++) {
    const ch = chars[i];
    if (!ch || ch.ignorable) continue;
    s += ch.u ?? ch.c ?? "";
    if (i < end && (ch.spaceAfter || ch.lineBreakAfter)) s += " ";
  }
  return s.replace(/-\s(?=\p{Ll})/gu, "").trim();
}
