/**
 * Tracks which paper the main window is currently showing: the paper open in
 * the selected reader tab, or the single selected item in the library view.
 */
import { suggestQuestions, type Suggestions } from "../../shared/chat-suggestions";
import { Emitter } from "./events";
import { paperTitle, refFromItem, getItem, type PaperRef } from "../pdf/paper";

export interface PaperContext {
  ref: PaperRef;
  title: string;
  /** Reader attachment item ID if the paper is open in the selected tab. */
  attachmentID: number | null;
  source: "reader" | "library";
}

/** 判断 Zotero 标签页类型是否为文库页（含未加载态 `library-*`）。 */
export function isLibraryTabType(type: string | undefined): boolean {
  return type === "library" || Boolean(type?.startsWith("library-"));
}

function sameCtx(a: PaperContext | null, b: PaperContext | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.ref.libraryID === b.ref.libraryID &&
    a.ref.itemKey === b.ref.itemKey &&
    a.attachmentID === b.attachmentID
  );
}

export class ContextTracker {
  readonly changes = new Emitter<PaperContext | null>();
  private lastPaper: PaperContext | null = null;
  private current: PaperContext | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private pending: ReturnType<typeof setTimeout> | undefined;
  private notifierID: string | null = null;

  start(): void {
    this.notifierID = Zotero.Notifier.registerObserver(
      {
        notify: () => {
          if (this.pending) return;
          this.pending = setTimeout(() => {
            this.pending = undefined;
            this.refresh();
          }, 50);
        },
      },
      ["tab", "item"],
      "gloss-context",
    );
    // Library selection has no cheap global event; poll lightly.
    this.timer = setInterval(() => this.refresh(), 800);
    this.refresh();
  }

  stop(): void {
    if (this.notifierID) Zotero.Notifier.unregisterObserver(this.notifierID);
    this.notifierID = null;
    clearTimeout(this.pending);
    this.pending = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
    this.changes.clear();
  }

  get(): PaperContext | null {
    return this.current;
  }

  last(): PaperContext | null {
    if (this.current) return this.current;
    if (!this.lastPaper) return null;
    const item = getItem(this.lastPaper.ref);
    if (!item || item.deleted) this.lastPaper = null;
    return this.lastPaper;
  }

  suggestions({ ref, title }: PaperContext): Suggestions {
    try {
      const item = getItem(ref);
      if (item)
        return suggestQuestions({
          title,
          itemType: Zotero.ItemTypes.getName(item.itemTypeID),
          abstract: item.getField("abstractNote") || "",
        });
    } catch (e) {
      Zotero.debug("[Gloss] 读取推荐问题元数据失败: " + e);
    }
    return suggestQuestions({ title, itemType: "", abstract: "" });
  }

  refresh(): void {
    const next = this.compute();
    if (!sameCtx(next, this.current)) {
      this.current = next;
      if (next) this.lastPaper = next;
      this.changes.emit(next);
    }
  }

  private compute(): PaperContext | null {
    const win = Zotero.getMainWindow();
    if (!win?.Zotero_Tabs) return null;
    try {
      const tabs = win.Zotero_Tabs;
      const selectedID = tabs.selectedID;
      if (tabs.selectedType === "reader" || tabs.selectedType === "reader-unloaded") {
        if (!selectedID) return null;
        const reader = Zotero.Reader.getByTabID(selectedID);
        const tabRecord = tabs._getTab?.(selectedID)?.["tab"] as
          | { data?: { itemID?: number } }
          | undefined;
        const itemID = reader?.itemID ?? tabRecord?.data?.itemID;
        if (!itemID) return null;
        const att = Zotero.Items.get(itemID);
        const ref = att && refFromItem(att);
        if (!ref) return null;
        return { ref, title: paperTitle(getItem(ref)), attachmentID: itemID, source: "reader" };
      }
      if (isLibraryTabType(tabs.selectedType)) {
        const items = win.ZoteroPane?.getSelectedItems?.() || [];
        if (items.length !== 1) return null;
        const ref = refFromItem(items[0]);
        if (!ref) return null;
        return { ref, title: paperTitle(getItem(ref)), attachmentID: null, source: "library" };
      }
    } catch (e) {
      Zotero.debug(`[Gloss] context error: ${e}`);
    }
    return null;
  }
}
