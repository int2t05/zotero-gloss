/**
 * 文章脉络（Paper outline）的锚点校验与图表题注定位。
 * 纯函数模块，无 Zotero 运行时依赖，供单测直接以 .ts 扩展名加载。
 */
// .ts extension: this module is also loaded directly by node --test
import { findQuoteSpan, normalizeForMatch, normalizeQuoteQuery, pageOrder } from "../pdf/text.ts";
import type { OutlineAnchor, OutlineNode, PaperOutline } from "./outline-schema.ts";

/** Normalized page text plus a map back to raw offsets, built lazily. */
export class PageIndex {
  private norm: (string | undefined)[] = [];
  readonly pages: string[];
  constructor(pages: string[]) {
    this.pages = pages;
  }
  get(i: number): string {
    let n = this.norm[i];
    if (n === undefined)
      n = this.norm[i] = normalizeForMatch(this.pages[i] || "").replace(/-/g, "");
    return n;
  }
}

/** Page (0-based) containing the quote, searching the hint page first, then outward. */
export function findQuotePage(index: PageIndex, quote: string, hint: number): number {
  const q = normalizeQuoteQuery(quote, true);
  if (q.length < 8) return -1;
  const opts = { minLength: 8, anchorFractions: [0.35], minAnchor: 10, maxSpanRatio: 1.5 };
  for (const p of pageOrder(index.pages.length, hint)) {
    if (findQuoteSpan(index.get(p), q, opts)) return p;
  }
  return -1;
}

const FIG_WORDS: Record<string, string> = {
  figure: "(?:figure|fig\\.?)",
  table: "(?:table|tab\\.?)",
  图: "图",
  表: "表",
};

/** Parse "Figure 3" / "Fig. 3a" / "Table II" / "图 3" into kind + number. */
export function parseFigureLabel(label: string): { kind: "figure" | "table"; num: string } | null {
  const m = String(label)
    .trim()
    .match(/^(figure|fig\.?|table|tab\.?|图|表)\s*([0-9]+|[IVXLC]+)/i);
  if (!m?.[1] || !m[2]) return null;
  const w = m[1].toLowerCase();
  return { kind: w.startsWith("t") || w === "表" ? "table" : "figure", num: m[2] };
}

/** Regex matching the start of a caption line for the label. */
export function captionRegex(label: string): RegExp | null {
  const p = parseFigureLabel(label);
  if (!p) return null;
  const words =
    p.kind === "table"
      ? `(?:${FIG_WORDS["table"]}|${FIG_WORDS["表"]})`
      : `(?:${FIG_WORDS["figure"]}|${FIG_WORDS["图"]})`;
  return new RegExp(`(^|\\n)\\s*${words}\\s*${p.num}\\s*[:.:：|]`, "i");
}

/** Page (0-based) with the caption for the figure label; prefers the hint page. */
export function findCaptionPage(
  pages: string[],
  label: string,
  hint: number,
): { page: number; caption: string } | null {
  const re = captionRegex(label);
  if (!re) return null;
  const order = [hint, ...pages.map((_, i) => i).filter((i) => i !== hint)].filter(
    (i) => i >= 0 && i < pages.length,
  );
  for (const p of order) {
    const pageText = pages[p];
    if (pageText === undefined) continue;
    const m = pageText.match(re);
    if (m) {
      const start = (m.index || 0) + (m[1]?.length ?? 0);
      const line = (pageText.slice(start).split("\n")[0] ?? "").trim();
      return { page: p, caption: line.slice(0, 90) };
    }
  }
  return null;
}

/** Fix anchor pages against the real text; drop anchors that can't be found. Returns stats. */
export function validateAnchors(
  outline: PaperOutline,
  pages: string[],
): { total: number; resolved: number } {
  const index = new PageIndex(pages);
  let total = 0;
  let resolved = 0;
  const fix = (n: OutlineNode) => {
    const out: OutlineAnchor[] = [];
    for (const a of n.anchors) {
      total++;
      const hint = a.page ? a.page - 1 : -1;
      if (a.figure) {
        const hit = findCaptionPage(pages, a.figure, hint);
        if (hit) {
          out.push({ page: hit.page + 1, figure: a.figure, caption: hit.caption });
          resolved++;
          continue;
        }
      }
      if (a.quote) {
        const p = findQuotePage(index, a.quote, hint);
        if (p !== -1) {
          out.push({
            page: p + 1,
            quote: a.quote,
            ...(a.comment ? { comment: a.comment } : {}),
            ...(a.figure ? { figure: a.figure } : {}),
          });
          resolved++;
          continue;
        }
      }
      if (a.caption) {
        const p = findQuotePage(index, a.caption, hint);
        if (p !== -1) {
          out.push({
            page: p + 1,
            ...(a.figure !== undefined ? { figure: a.figure } : {}),
            caption: a.caption,
          });
          resolved++;
          continue;
        }
      }
      // Page-only fallback keeps the node clickable
      if (a.page) out.push({ page: a.page, ...(a.figure ? { figure: a.figure } : {}) });
    }
    // de-duplicate
    const seen = new Set<string>();
    n.anchors = out.filter((a) => {
      const k = `${a.page}|${a.quote || ""}|${a.figure || ""}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    n.children.forEach(fix);
  };
  outline.sections.forEach(fix);
  return { total, resolved };
}
