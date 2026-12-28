const STYLE_ID = "gloss-docked-toolbar";

/** Zotero PDF 阅读器停靠工具栏的共享选择器，供生产注入与 GUI 冒烟单点复用。 */
export const DOCKED_TOOLBAR_SELECTORS = {
  pageCount: "#numPages > div",
  toolButton: ".toolbar .center.tools .toolbar-button",
} as const;

export function removeDockedToolbarStyle(doc: Document): void {
  doc.getElementById(STYLE_ID)?.remove();
}

export function syncDockedToolbar(
  doc: Document,
  reader: ZoteroReader,
  owner: Document,
  docked: boolean,
): void {
  if (!reader.tabID || reader._iframe?.ownerDocument !== owner) return;
  const existing = doc.getElementById(STYLE_ID);
  if (
    !docked ||
    !doc.querySelector(`.toolbar .start ${DOCKED_TOOLBAR_SELECTORS.pageCount}`) ||
    !doc.querySelector(DOCKED_TOOLBAR_SELECTORS.toolButton)
  ) {
    existing?.remove();
    return;
  }
  if (existing || !doc.head) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  // 总页数绝对定位，窄屏时须参与布局。缩小左组间距补回占用的空间。
  style.textContent = `
    @media (max-width: 850px) {
      .toolbar .start { column-gap: 2px !important; }
      .toolbar #numPages { padding-inline-end: 4px; }
      .toolbar ${DOCKED_TOOLBAR_SELECTORS.pageCount} { position: static !important; white-space: nowrap; }
    }
  `;
  doc.head.append(style);
}
