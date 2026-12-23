/**
 * 文章脉络 SVG 叠加层纯工具：统一命名空间节点构造与引导线贝塞尔路径计算。
 */
export const SVG_NS = "http://www.w3.org/2000/svg";

export function makeSvgEl(
  doc: Document,
  tag: string,
  attrs: Record<string, string> = {},
): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** 计算节点与目标段落/图表之间的引导线起点、终点与三次贝塞尔路径（自动适配左右停靠）。 */
export function guideConnectorPath(
  fromRect: { left: number; right: number; top: number; height: number },
  target: { x: number; y: number; w: number; h: number },
  view: { top: number; bottom: number },
): { sx: number; sy: number; ex: number; ey: number; d: string } {
  const onRight = fromRect.left > target.x + target.w;
  const sx = onRight ? fromRect.left - 3 : fromRect.right + 3;
  const sy = Math.max(
    view.top + 4,
    Math.min(view.bottom - 4, fromRect.top + Math.min(11, fromRect.height / 2)),
  );
  const ex = onRight ? target.x + target.w + 3 : target.x - 3;
  const ey = Math.max(
    target.y + 4,
    Math.min(
      target.y + target.h - 4,
      Math.max(view.top + 12, Math.min(view.bottom - 12, target.y + Math.min(14, target.h / 2))),
    ),
  );
  const dx = (onRight ? -1 : 1) * Math.max(24, Math.abs(ex - sx) * 0.5);
  return { sx, sy, ex, ey, d: `M ${sx} ${sy} C ${sx + dx} ${sy}, ${ex - dx} ${ey}, ${ex} ${ey}` };
}
