export const HTML_NS = "http://www.w3.org/1999/xhtml";

export function h(
  doc: Document,
  tag: string,
  attrs: Record<string, string> = {},
  children: (Node | string)[] = [],
): HTMLElement {
  const el = doc.createElementNS(HTML_NS, tag) as HTMLElement;
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "text") el.textContent = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) el.append(c);
  return el;
}

export function ensureStylesheet(
  doc: Document,
  id = "gloss-css",
  href = "chrome://gloss/content/panel.css",
): void {
  // 在宿主窗口注入组件样式前先确保设计 Token 已加载（独立作用域，不污染 Zotero :root）
  if (id === "gloss-css" || id === "gloss-outline-css") {
    ensureStylesheet(doc, "gloss-tokens-css", "chrome://gloss/content/tokens.css");
  }
  if (doc.getElementById(id)) return;
  // Versioned URL: the document caches sheets by URL, so an in-place plugin update would
  // otherwise keep showing the previous stylesheet until Zotero restarts.
  const v = typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : "dev";
  const link = h(doc, "link", { id, rel: "stylesheet", href: `${href}?v=${v}` });
  (doc.head || doc.documentElement)?.appendChild(link);
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** 弹出 Zotero 原生非阻塞提示窗口（替代阻塞式 `alert()`）。 */
export function showNotice(headline: string, description?: string, closeMs = 1600): void {
  const pw = new Zotero.ProgressWindow({ closeOnClick: true });
  pw.changeHeadline(headline);
  if (description) pw.addDescription(description);
  pw.show();
  pw.startCloseTimer(closeMs);
}
