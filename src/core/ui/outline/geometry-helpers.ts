/**
 * 文章脉络侧栏的纯几何与标签辅助函数。
 * 零 DOM/Zotero 运行时依赖，供 `node --test` 直接单测。
 */
import type { OutlineAnchor } from "../../outline-schema.ts";
import type { Box } from "./types.ts";

/** 生成 DOMRect 的取整签名字符串，用于廉价比较位置变化。 */
export function rectSig(r: { left: number; top: number; width: number; height: number }): string {
  return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
}

/** 判断点 (x, y) 是否落在矩形框 b（外扩 margin m）内。 */
export function isInsideBox(b: Box | null, x: number, y: number, m = 0): boolean {
  return !!b && x >= b.left - m && x <= b.right + m && y >= b.top - m && y <= b.bottom + m;
}

/** 根据宿主矩形与遮挡弹窗矩形列表，计算 evenodd 挖洞 SVG 路径；无重叠时返回空串。 */
export function buildEvenOddHolePath(
  container: { left: number; top: number; width: number; height: number },
  boxes: Box[],
  pad = 6,
): string {
  const holes = boxes
    .map((b) => ({
      x: Math.max(0, b.left - pad - container.left),
      y: Math.max(0, b.top - pad - container.top),
      x2: Math.min(container.width, b.right + pad - container.left),
      y2: Math.min(container.height, b.bottom + pad - container.top),
    }))
    .filter((h) => h.x2 > h.x && h.y2 > h.y);
  if (!holes.length) return "";
  const f = (n: number) => Math.round(n * 10) / 10;
  let d = `M0 0 H${f(container.width)} V${f(container.height)} H0 Z`;
  for (const h of holes) {
    d += ` M${f(h.x)} ${f(h.y)} H${f(h.x2)} V${f(h.y2)} H${f(h.x)} Z`;
  }
  return d;
}

/** 生成大纲锚点的简短展示标签（如“图 2 · p.5”“¶ p.3”“p.1”）。 */
export function anchorLabel(a: OutlineAnchor): string {
  if (a.figure) {
    const short = a.figure
      .replace(/^figure\s*/i, "图 ")
      .replace(/^fig\.?\s*/i, "图 ")
      .replace(/^table\s*/i, "表 ")
      .replace(/^tab\.?\s*/i, "表 ");
    return `${short} · p.${a.page}`;
  }
  return a.quote ? `¶ p.${a.page}` : `p.${a.page}`;
}
