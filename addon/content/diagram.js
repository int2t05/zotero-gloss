// 独立 Mermaid 图表查看器：使用 CSS transform 实现无边界自由平移与缩放。
const arg = window.arguments?.[0] || {};
const img = document.getElementById("img");
const stage = document.getElementById("stage");
const zoomEl = document.getElementById("zoom");
const MIN_SCALE = 0.1;
const MAX_SCALE = 6;
let scale = 1;
let tx = 0;
let ty = 0;

const clampScale = (s) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, s));
const getSize = () => ({
  w: img.offsetWidth || img.naturalWidth,
  h: img.offsetHeight || img.naturalHeight,
});
const apply = () => {
  if (!img.naturalWidth) return;
  img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  zoomEl.textContent = Math.round(scale * 100) + "%";
};
const centerAt = (nextScale) => {
  const { w, h } = getSize();
  if (!w || !h) return;
  scale = clampScale(nextScale);
  tx = (stage.clientWidth - w * scale) / 2;
  ty = (stage.clientHeight - h * scale) / 2;
  apply();
};
const fit = () => {
  const { w, h } = getSize();
  if (!w || !h) return;
  const maxW = Math.max(1, stage.clientWidth - 40);
  const maxH = Math.max(1, stage.clientHeight - 40);
  centerAt(Math.min(maxW / w, maxH / h, 4));
};
// 以舞台坐标 (px, py) 为锚点缩放，保持指针下的图内位置不动。
const zoomAt = (nextScale, px, py) => {
  if (!img.naturalWidth) return;
  const target = clampScale(nextScale);
  if (target === scale) return;
  const ratio = target / scale;
  tx = px - (px - tx) * ratio;
  ty = py - (py - ty) * ratio;
  scale = target;
  apply();
};
const zoomCenter = (nextScale) => {
  zoomAt(nextScale, stage.clientWidth / 2, stage.clientHeight / 2);
};

img.addEventListener("load", fit);
if (arg.src && /^data:image\/svg\+xml/.test(arg.src)) img.src = arg.src;
document.getElementById("fit").onclick = fit;
document.getElementById("one").onclick = () => centerAt(1);
document.getElementById("plus").onclick = () => zoomCenter(scale * 1.25);
document.getElementById("minus").onclick = () => zoomCenter(scale / 1.25);
document.getElementById("copy").onclick = async (e) => {
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(arg.code || "");
    btn.textContent = "已复制";
  } catch {
    btn.textContent = "复制失败";
  }
  setTimeout(() => (btn.textContent = "复制源码"), 1500);
};

stage.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (!e.deltaY) return;
    const rect = stage.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    zoomAt(scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1), px, py);
  },
  { passive: false },
);

stage.addEventListener("dblclick", fit);

let drag = null;
stage.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  drag = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, tx, ty };
  stage.classList.add("dragging");
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  tx = drag.tx + (e.clientX - drag.x);
  ty = drag.ty + (e.clientY - drag.y);
  apply();
});
const stopDrag = (e) => {
  if (!drag || (e && e.pointerId !== drag.pointerId)) return;
  const id = drag.pointerId;
  drag = null;
  stage.classList.remove("dragging");
  if (stage.hasPointerCapture?.(id)) {
    stage.releasePointerCapture(id);
  }
};
stage.addEventListener("pointerup", stopDrag);
stage.addEventListener("pointercancel", stopDrag);
stage.addEventListener("lostpointercapture", stopDrag);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") window.close();
});
