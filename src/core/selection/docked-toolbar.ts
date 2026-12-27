const STYLE_ID = "gloss-docked-toolbar";

export function syncDockedToolbar(doc: Document, docked: boolean): void {
  const existing = doc.getElementById(STYLE_ID);
  if (!docked) {
    existing?.remove();
    return;
  }
  if (existing || !doc.head) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  // 总页数绝对定位，窄屏时须参与布局。缩小左组间距补回占用的空间。
  style.textContent = `
    @media (max-width: 850px) {
      .toolbar .start:has(#numPages > div) { column-gap: 2px !important; }
      .toolbar #numPages:has(> div) { padding-inline-end: 4px; }
      .toolbar #numPages > div { position: static !important; white-space: nowrap; }
    }
  `;
  doc.head.append(style);
}
