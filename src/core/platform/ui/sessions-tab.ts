import { h } from "./dom";

export const SESSIONS_TAB_TYPE = "gloss-sessions";

export class SessionsTab {
  private tabID: string | null = null;
  constructor(private readonly win: ZoteroMainWindow) {}
  open(): string | null {
    const tabs = this.win.Zotero_Tabs;
    if (!tabs?.add) return null;
    const known = this.tabID && tabs._getTab?.(this.tabID)?.tab;
    const existing =
      known && known["type"] === SESSIONS_TAB_TYPE
        ? this.tabID
        : tabs._tabs?.find((t) => t.type === SESSIONS_TAB_TYPE)?.id;
    if (existing) {
      this.tabID = existing;
      tabs.select(existing);
      return existing;
    }
    const { id, container } = tabs.add({
      type: SESSIONS_TAB_TYPE,
      title: "会话管理",
      data: {},
      select: true,
      onClose: () => {
        this.tabID = null;
      },
    });
    const buildId = typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : "dev";
    container.style.cssText =
      "display:flex;flex-direction:column;width:100%;height:100%;min-height:0;";
    container.append(
      h(this.win.document, "iframe", {
        src: `chrome://gloss/content/sessions.html?v=${buildId}`,
        style: "border:0;flex:1;width:100%;height:100%;min-height:0;",
      }),
    );
    this.tabID = id;
    return id;
  }
  destroy(): void {
    const id = this.tabID;
    this.tabID = null;
    if (id)
      try {
        this.win.Zotero_Tabs?.close?.(id, {
          skipHistory: true,
          skipWindowClose: true,
          skipFocus: true,
        });
      } catch (error) {
        Zotero.logError(error);
      }
  }
}
