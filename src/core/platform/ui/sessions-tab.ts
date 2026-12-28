import { errorMessage } from "../../../shared/error-message.ts";
import type { PaperRef } from "../../pdf/paper";
import type { SessionMeta } from "../../sessions/store";
import { isLibraryTabType } from "../context";
import { h } from "./dom";

export const SESSIONS_TAB_TYPE = "gloss-sessions";

export class SessionsTab {
  private tabID: string | null = null;
  constructor(private readonly win: ZoteroMainWindow) {}
  open(): string | null {
    const tabs = this.win.Zotero_Tabs;
    if (!tabs?.add) return null;
    // Zotero 7+ 无公开标签页查询 API，通过内部列表复用已有页。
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

interface OpenPaperSessionDeps {
  getSession(id: string): Promise<SessionMeta | null>;
  setActive(ref: PaperRef, id: string): Promise<void>;
  getItem(ref: PaperRef): ZoteroItem | null;
  findReaderForPaper(ref: PaperRef): ZoteroReader | null;
  getMainAttachment(item: ZoteroItem): Promise<ZoteroItem | null>;
  ensureReader(id: number): Promise<ZoteroReader>;
  selectReaderTab(reader: ZoteroReader): void;
  selectLibraryItem(item: ZoteroItem): Promise<void>;
  notifyFallback(): void;
  refreshContext(): void;
  showPanel(): void;
  emitOpenSession(meta: SessionMeta): void;
}

/** Zotero 7+ 无公开标签页查询 API，统一在此访问内部 `_tabs` 查找首个文库标签页。 */
export function findLibraryTabId(tabs: ZoteroTabsGlobal | undefined): string | null {
  return tabs?._tabs?.find((t) => isLibraryTabType(t.type))?.id ?? null;
}

export async function openPaperSession(id: string, deps: OpenPaperSessionDeps): Promise<boolean> {
  const meta = await deps.getSession(id);
  if (!meta) return false;
  const ref = { libraryID: meta.libraryID, itemKey: meta.itemKey };
  const item = deps.getItem(ref);
  if (!item || item.deleted) throw new Error("目标文献不存在或已在回收站");
  // 先校验目标文献有效，再在切换标签页前写入活跃会话以便侧栏直接读取。
  await deps.setActive(ref, meta.id);
  let reader = deps.findReaderForPaper(ref);
  if (!reader) {
    const att = await deps.getMainAttachment(item);
    if (att?.isPDFAttachment?.()) {
      try {
        reader = await deps.ensureReader(att.id);
      } catch (error) {
        Zotero.logError(error);
        try {
          await deps.selectLibraryItem(item);
        } catch (fallbackError) {
          // 选中失败时不调用“已在文库中选中”的成功提示，改由异常同时携带 PDF 打开与回退失败摘要。
          throw new Error(
            `无法打开 PDF（${errorMessage(error)}），回退文库失败：${errorMessage(fallbackError)}`,
            { cause: fallbackError },
          );
        }
        deps.notifyFallback();
      }
    } else await deps.selectLibraryItem(item);
  }
  if (reader) deps.selectReaderTab(reader);
  deps.refreshContext();
  deps.showPanel();
  deps.emitOpenSession(meta);
  return true;
}
