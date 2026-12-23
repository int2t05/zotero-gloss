/**
 * 宿主浮动面板 / 快捷卡片共用的指针拖拽与 8 向缩放辅助。
 * 统一监听 pointerup / pointercancel / lostpointercapture，避免指针捕获异常丢失时残留 gl-dragging 状态。
 */
const HTML_NS = "http://www.w3.org/1999/xhtml";

export const RESIZE_DIRS = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;

export interface RectBox {
  l: number;
  t: number;
  w: number;
  h: number;
}

/** 绑定一次性指针拖拽会话，保证结束回调与监听清理仅执行一次。 */
export function bindPointerDrag(
  target: HTMLElement,
  e: PointerEvent,
  handlers: {
    onMove: (ev: PointerEvent) => void;
    onEnd?: (ev: PointerEvent) => void;
  },
): void {
  let finished = false;
  target.setPointerCapture(e.pointerId);

  const move = (ev: PointerEvent) => {
    if (finished) return;
    handlers.onMove(ev);
  };
  const end = (ev: PointerEvent) => {
    if (finished) return;
    finished = true;
    target.removeEventListener("pointermove", move);
    target.removeEventListener("pointerup", end);
    target.removeEventListener("pointercancel", end);
    target.removeEventListener("lostpointercapture", end);
    handlers.onEnd?.(ev);
  };

  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", end);
  target.addEventListener("pointercancel", end);
  target.addEventListener("lostpointercapture", end);
}

/** 按指定方向与偏移量计算 8 向缩放后的矩形（受最小宽高约束）。 */
export function computeResizeRect(
  start: RectBox,
  dir: string,
  dx: number,
  dy: number,
  minW: number,
  minH: number,
): RectBox {
  let { l, t, w, h: hh } = start;
  if (dir.includes("e")) w = Math.max(minW, start.w + dx);
  if (dir.includes("s")) hh = Math.max(minH, start.h + dy);
  if (dir.includes("w")) {
    w = Math.max(minW, start.w - dx);
    l = start.l + (start.w - w);
  }
  if (dir.includes("n")) {
    hh = Math.max(minH, start.h - dy);
    t = start.t + (start.h - hh);
  }
  return { l, t, w, h: hh };
}

/** 为容器追加 8 个方向的缩放手柄。 */
export function attachResizeHandles(
  doc: Document,
  container: HTMLElement,
  onStart: (e: PointerEvent, dir: string) => void,
): void {
  for (const dir of RESIZE_DIRS) {
    const rh = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    rh.setAttribute("class", "gl-rh");
    rh.setAttribute("data-dir", dir);
    rh.addEventListener("pointerdown", (e) => onStart(e as PointerEvent, dir));
    container.append(rh);
  }
}
