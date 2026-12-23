/** 保留文本节点、结构引用和原有批注。 */
export function readingRole(text: string, index: number): string {
  const t = text.trim();
  if (/^(?:Abstract\b|摘要)/i.test(t)) return "abstract";
  if (/^(?:Index Terms|Key[\s-]?words|关键词)\s*[:：—–-]/i.test(t)) return "keywords";
  if (/^(?:references|bibliography|参考文献|參考文獻)$/i.test(t)) return "references";
  if (
    /^Authorized licensed use limited to:/i.test(t) ||
    (t.length < 180 && /\b(?:IEEE|ACM)\b.*\bVOL\.\s*\d+,\s*NO\./i.test(t))
  )
    return "running";
  if (
    index < 25 &&
    (/^(?:Manuscript received|Digital Object Identifier|DOI\s*[:：]\s*10\.|(?:收稿日期|修回日期|作者简介|通信作者|基金项目)\s*[:：]|E-?mail\s*[:：]\s*\S+@)/i.test(
      t,
    ) ||
      (/\b(?:are|is) with the\b/i.test(t) && /e-?mail|@/i.test(t)))
  )
    return "metadata";
  if (/^[IVX]+\.\s+[A-Z][^.!?]{2,90}$/.test(t)) return "section";
  return "";
}

/** 同一侧页边至少出现三页才视为重复页眉或页脚。 */
export function repeatedMargins(
  blocks: { index: number; text: string }[],
  structure: any,
): Set<number> {
  const groups = new Map<string, { pages: Set<number>; indices: number[] }>();
  for (const { index, text } of blocks) {
    const rects = structure?.content?.[index]?.anchor?.pageRects;
    if (rects?.length !== 1 || text.length > 160 || !text.trim()) continue;
    const [page, , bottom, , top] = rects[0];
    const bounds = structure.catalog?.pages?.[page]?.viewRect;
    if (!bounds || !(bounds[3] > bounds[1])) continue;
    const limit = (bounds[3] - bounds[1]) * 0.08;
    const side = bottom >= bounds[3] - limit ? "top" : top <= bounds[1] + limit ? "bottom" : "";
    if (!side) continue;
    const key =
      side +
      ":" +
      text
        .trim()
        .replace(/^\d+\b|\b\d+$/g, "#")
        .replace(/\s+/g, " ");
    let group = groups.get(key);
    if (!group) {
      group = { pages: new Set(), indices: [] };
      groups.set(key, group);
    }
    group.pages.add(page);
    group.indices.push(index);
  }
  return new Set([...groups.values()].filter((g) => g.pages.size >= 3).flatMap((g) => g.indices));
}
