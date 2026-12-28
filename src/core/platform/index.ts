import "./polyfill-install";
import { disposePolyfills, installPolyfills } from "./polyfill";
import {
  getWebMcpDraft,
  applyWebMcpDraft,
  readingDefaults,
  getSettings,
  saveSettings,
  type QuickAction,
  type Settings,
} from "./config";
import {
  editPaperAnnotationComment,
  getAnnotations,
  resolveAnnotation,
  softDeletePaperAnnotations,
  type EditableAttachmentLike,
} from "../annotation/annotate";
import { ContextTracker } from "./context";
import { globalEvents } from "./events";
import { fetchRemoteModels, listModels, testConnection, testModel } from "../runtime/llm";
import {
  agyPluginStatus,
  installAgyPlugin,
  refreshAgyModels,
  uninstallAgyPlugin,
} from "../runtime/agents/agy";
import { detectCli, disposeCliProcesses } from "../runtime/agents/runner";
import { CLI_PRESET_MODELS, type CliProviderId } from "../runtime/agents/providers";
import * as workspaces from "../runtime/agents/workspace";
import {
  getItem,
  getMainAttachment,
  readPaperPage,
  resolveContextAttachment,
  type ContextAttachmentLike,
  type PaperRef,
} from "../pdf/paper";
import { IMAGE_ACTIONS, QuickService, type Selection } from "../selection/quick";
import {
  ensureReader,
  findReader,
  findReaderForPaper,
  navigateToPage,
  selectReaderTab,
} from "./reader-utils";
import { findLibraryTabId, openPaperSession, SessionsTab } from "./ui/sessions-tab";
import { SessionManager } from "../sessions/sessions";
import { cancelMiner, clearMinerCache, minerCacheBytes, parsePdf } from "../pdf/mineru";
import { ParseError } from "../pdf/mineru-parser";
import { closeStore, getSession, openStore } from "../sessions/store";
import { ChatPanel } from "./ui/panel";
import { OutlineService } from "../outline/outline";
import { OutlineGutter } from "../outline/ui/index";
import { QuickCard } from "../selection/quickcard";
import {
  injectToolbarIntoOpenReaders,
  registerReaderHooks,
  removeToolbarFromReaders,
  syncReaderToolbars,
} from "../selection/reader-hooks";
import { registerDevEndpoint, unregisterDevEndpoint } from "./dev";
import { registerMcpEndpoint, unregisterMcpEndpoint } from "../runtime/mcp/bridge";
import { cancelRegionSelect, selectRegion, type SelectedRegion } from "../selection/region-select";
import { BRAND, BRAND_ZH } from "./ui/mark";
import { showNotice } from "./ui/dom";
import { renderRegion, type RenderedRegion } from "../pdf/vision";
import type { GlossApi, ReadingApi } from "../../shared/protocol";

function hasAnnotations(
  attachment: ContextAttachmentLike,
): attachment is ContextAttachmentLike & EditableAttachmentLike {
  return typeof (attachment as { getAnnotations?: unknown }).getAnnotations === "function";
}

function requireAnnotationAttachment(attachment: ContextAttachmentLike): EditableAttachmentLike {
  if (!hasAnnotations(attachment)) {
    throw new Error("当前附件不支持批注操作");
  }
  return attachment;
}

class GlossAddon implements GlossApi {
  readonly pluginID = __PLUGIN_ID__;
  readonly version = __PLUGIN_VERSION__;
  readonly events = globalEvents;
  readonly context = new ContextTracker();
  readonly sessions = new SessionManager(() => this.context.get());
  readonly reading: ReadingApi = {
    page: async (number?: number) => {
      const { attachment } = await resolveContextAttachment(this.context);
      return readPaperPage(attachment, number);
    },
    annotations: async () => {
      const { attachment } = await resolveContextAttachment(this.context);
      return getAnnotations(attachment);
    },
    edit: async (key: string, previous: string, comment: string) => {
      const { attachment } = await resolveContextAttachment(this.context);
      return editPaperAnnotationComment(
        requireAnnotationAttachment(attachment),
        key,
        previous,
        comment,
      );
    },
    remove: async (keys: string[]) => {
      const { attachment } = await resolveContextAttachment(this.context);
      const win = Zotero.getMainWindow();
      const result = await softDeletePaperAnnotations(
        requireAnnotationAttachment(attachment),
        keys,
        {
          confirm: (count) =>
            Boolean(
              win?.confirm(`将当前附件选中的 ${count} 条批注移入 Zotero 回收站？可在回收站恢复。`),
            ),
          beforeDelete: async () => {
            if ((await resolveContextAttachment(this.context)).attachment.id !== attachment.id) {
              throw new Error("当前论文已变化");
            }
          },
        },
      );
      return !result.cancelled;
    },
  };
  readonly quick = new QuickService(this.sessions);
  readonly outline = new OutlineService();
  panel: ChatPanel | null = null;
  gutter: OutlineGutter | null = null;
  card: QuickCard | null = null;
  private sessionsTab: SessionsTab | null = null;
  private win: ZoteroMainWindow | null = null;
  private menuItems: Element[] = [];
  private injectTimer: ReturnType<typeof setTimeout> | undefined;
  private onKey = (e: KeyboardEvent) => {
    const accel = Zotero.isMac ? e.metaKey : e.ctrlKey;
    if (accel && e.shiftKey && (e.key === "k" || e.key === "K")) {
      const reader = this.currentReader();
      if (reader) {
        e.preventDefault();
        this.startRegionAsk(reader);
      }
    }
  };
  private unsubs: (() => void)[] = [];

  async startup(): Promise<void> {
    await openStore();
    if (__DEV__) registerDevEndpoint(this);
    registerMcpEndpoint();
    registerReaderHooks(this);
    injectToolbarIntoOpenReaders(this);
    // Readers restored from the previous session may still be loading.
    this.injectTimer = setTimeout(() => injectToolbarIntoOpenReaders(this), 3000);
    try {
      await Zotero.PreferencePanes.register({
        pluginID: this.pluginID,
        src: rootURI + "content/prefs.xhtml",
        label: BRAND,
        image: rootURI + "content/icons/icon.svg",
      });
    } catch (e) {
      Zotero.logError(e);
    }
    const seenReaders = new WeakSet<object>();
    this.unsubs.push(
      this.context.changes.on((ctx) => {
        this.sessions.paperChanged(ctx?.ref ?? null);
        if (ctx?.attachmentID) {
          // 初次选中标签时，阅读器实例可能仍在加载。
          const tabs = Zotero.getMainWindow()?.Zotero_Tabs;
          const selectedID = tabs?.selectedID;
          const rawTab = selectedID ? tabs._getTab?.(selectedID)?.["tab"] : undefined;
          const tab =
            (rawTab && typeof rawTab === "object" ? rawTab : undefined) ??
            (selectedID ? Zotero.Reader.getByTabID(selectedID) : undefined);
          if (tab && !seenReaders.has(tab)) {
            seenReaders.add(tab);
            void this.runMiner(ctx.attachmentID, false);
          }
        }
        cancelRegionSelect();
        this.quick.cancel();
        this.panel?.setTitle(ctx ? ctx.title : BRAND);
      }),
      this.quick.changes.on((job) => {
        if (!job) this.card?.close();
      }),
    );
    this.context.start();
    const win = Zotero.getMainWindow();
    if (win?.document?.readyState === "complete") this.onMainWindowLoad(win);
    // Warm up Antigravity's model catalog automatically if agy is enabled
    const s = getSettings();
    if (s.cliAgyEnabled && !s.cliAgyCatalog) {
      void refreshAgyModels().catch((e) => Zotero.debug(`[Gloss] agy models warmup: ${e}`));
    }
  }

  onMainWindowLoad(win: ZoteroMainWindow): void {
    if (this.win === win) return;
    if (this.win) this.onMainWindowUnload(this.win);
    this.win = win;
    installPolyfills(win); // fills anything still missing if no other source window existed
    this.sessionsTab = new SessionsTab(win);
    this.panel = new ChatPanel(win, (docked) => syncReaderToolbars(win.document, docked));
    this.panel.setTitle(this.context.get()?.title || BRAND);
    this.card = new QuickCard(
      win,
      () => this.quick.cancel(),
      () => {
        const job = this.quick.job;
        this.panel?.show();
        if (job?.sessionId) {
          void this.sessions.setActive(job.paper, job.sessionId).catch((e) => Zotero.logError(e));
          globalEvents.emit({ type: "open-session", ...job.paper, sessionId: job.sessionId });
        }
        this.card?.close();
      },
    );
    this.gutter = new OutlineGutter(win, this.outline, this.context);
    this.addMenu(win);
    win.addEventListener("keydown", this.onKey, true);
  }

  onMainWindowUnload(win: ZoteroMainWindow): void {
    if (this.win !== win) return;
    win.removeEventListener("keydown", this.onKey, true);
    cancelRegionSelect();
    this.quick.cancel();
    this.sessionsTab?.destroy();
    this.sessionsTab = null;
    this.panel?.destroy();
    this.card?.destroy();
    this.gutter?.destroy();
    this.gutter = null;
    for (const m of this.menuItems) m.remove();
    this.menuItems = [];
    this.panel = null;
    this.card = null;
    this.win = null;
  }

  private async runMiner(id: number | undefined, manual: boolean): Promise<void> {
    const att = id ? Zotero.Items.get(id) || null : null;
    if (!att?.isPDFAttachment?.()) {
      if (manual) showNotice("MinerU", "请先打开 PDF 阅读器");
      return;
    }
    if (manual && !getSettings().minerEnabled) {
      this.openSettings();
      return;
    }
    try {
      if (manual) showNotice("MinerU", "正在解析当前 PDF，可在工具菜单取消");
      const saved = await parsePdf(att, manual);
      if (saved) showNotice("MinerU", "解析完成，重新读取正文即可使用");
      else if (manual) showNotice("MinerU", "此 PDF 正在解析");
    } catch (error) {
      showNotice(
        "MinerU",
        (error instanceof ParseError ? error.message : "解析失败") + "。无缓存时继续使用内置提取。",
        4500,
      );
    }
  }

  private addMenu(win: ZoteroMainWindow): void {
    const doc = win.document as Document & { createXULElement(tag: string): Element };
    const popup = doc.getElementById("menu_ToolsPopup");
    if (!popup) return;
    const sep = doc.createXULElement("menuseparator");
    const toggle = doc.createXULElement("menuitem");
    toggle.setAttribute("label", `${BRAND} 聊天面板`);
    toggle.addEventListener("command", () => this.togglePanel());
    const outline = doc.createXULElement("menuitem");
    outline.setAttribute("label", `${BRAND} 文章脉络`);
    outline.addEventListener("command", () => this.toggleOutline());
    const settings = doc.createXULElement("menuitem");
    settings.setAttribute("label", `${BRAND} 设置…`);
    settings.addEventListener("command", () => this.openSettings());
    const sessions = doc.createXULElement("menuitem");
    sessions.setAttribute("label", `${BRAND} 会话管理`);
    sessions.addEventListener("command", () => this.openSessions());
    const parse = doc.createXULElement("menuitem");
    parse.setAttribute("label", BRAND + " · MinerU 上传并解析 / 重新解析当前 PDF");
    parse.addEventListener("command", () => {
      this.context.refresh();
      void this.runMiner(this.context.get()?.attachmentID ?? undefined, true);
    });
    const cancel = doc.createXULElement("menuitem");
    cancel.setAttribute("label", BRAND + " · 取消全部 MinerU 解析");
    cancel.addEventListener("command", cancelMiner);
    this.menuItems = [sep, toggle, outline, sessions, parse, cancel, settings];
    popup.append(...this.menuItems);
  }

  async shutdown(): Promise<void> {
    cancelMiner();
    for (const u of this.unsubs) u();
    clearTimeout(this.injectTimer);
    try {
      removeToolbarFromReaders();
    } catch (e) {
      Zotero.logError(e);
    }
    this.outline.dispose();
    this.context.stop();
    if (this.win) this.onMainWindowUnload(this.win);
    await this.sessions.dispose();
    disposeCliProcesses();
    globalEvents.clear();
    const settingsWindows = Services.wm.getEnumerator("gloss:settings");
    while (settingsWindows.hasMoreElements()) settingsWindows.getNext().close();
    if (__DEV__) unregisterDevEndpoint();
    unregisterMcpEndpoint();
    disposePolyfills();
    await closeStore();
  }

  // ------------------------------------------------------------------ API used by the web UI

  readonly getWebMcpDraft = getWebMcpDraft;
  readonly applyWebMcpDraft = applyWebMcpDraft;
  readonly minerCacheBytes = minerCacheBytes;
  async clearParsedPdfs(): Promise<void> {
    cancelMiner();
    await clearMinerCache();
  }
  readonly readingDefaults = readingDefaults;

  getSettings(mode?: "draft"): Settings {
    return getSettings(mode);
  }

  saveSettings(patch: Partial<Settings>): void {
    const previous = getSettings();
    if (
      (["minerEnabled", "minerAuto", "minerKey", "minerBaseUrl"] as const).some(
        (k) => patch[k] !== undefined && patch[k] !== previous[k],
      )
    )
      cancelMiner();
    saveSettings(JSON.parse(JSON.stringify(patch)));
    this.sessions.refreshAll();
    globalEvents.emit({ type: "settings-changed" });
  }

  /** Models of all configured sources; `override` previews unsaved settings. */
  listModels(override?: Partial<Settings>) {
    return listModels(override ? JSON.parse(JSON.stringify(override)) : undefined);
  }

  testConnection() {
    return testConnection();
  }

  fetchRemoteModels() {
    return fetchRemoteModels();
  }

  testModel(id: string) {
    return testModel(String(id));
  }

  /** CLI agents and their workspaces (settings page). */
  readonly cli = {
    detect: (provider: CliProviderId) => detectCli(provider),
    presets: (provider: CliProviderId) => CLI_PRESET_MODELS[provider] || [],
    refreshAgyModels: () => refreshAgyModels(),
    agyStatus: () => agyPluginStatus(),
    installAgy: () => installAgyPlugin(this.version),
    uninstallAgy: () => uninstallAgyPlugin(),
    workspaceRoot: () => workspaces.workspaceRoot(),
    defaultWorkspaceRoot: () => workspaces.defaultWorkspaceRoot(),
    listWorkspaces: () => workspaces.listWorkspaces(),
    reveal: (dir?: string) => workspaces.revealWorkspace(dir || workspaces.workspaceRoot()),
    removeWorkspace: (dir: string) => workspaces.removeWorkspace(String(dir)),
    cleanOrphans: () => workspaces.cleanOrphanWorkspaces(),
    pruneAttachments: (days = 30) => workspaces.pruneAttachments(days),
  };

  imageActions() {
    return IMAGE_ACTIONS;
  }

  togglePanel(): void {
    this.panel?.toggle();
  }

  toggleOutline(): void {
    this.gutter?.toggle();
  }

  openSessions(): void {
    this.sessionsTab?.open();
  }

  openSession(id: string): Promise<boolean> {
    return openPaperSession(id, {
      getSession,
      setActive: (ref, sessionId) => this.sessions.setActive(ref, sessionId),
      getItem,
      findReaderForPaper,
      getMainAttachment,
      ensureReader,
      selectReaderTab,
      selectLibraryItem: async (item) => {
        const win = Zotero.getMainWindow() ?? this.win;
        const tabs = win?.Zotero_Tabs;
        const libraryId = findLibraryTabId(tabs);
        if (libraryId) tabs?.select(libraryId);
        if (!(await win?.ZoteroPane?.selectItem?.(item.id))) throw new Error("无法选中目标文献");
      },
      notifyFallback: () => showNotice("会话管理", "无法打开 PDF，已在文库中选中目标文献"),
      refreshContext: () => this.context.refresh(),
      showPanel: () => this.panel?.show(),
      emitOpenSession: ({ libraryID, itemKey, id: sessionId }) =>
        globalEvents.emit({ type: "open-session", libraryID, itemKey, sessionId }),
    });
  }

  openSettings(): void {
    const existing = Services.wm.getMostRecentWindow("gloss:settings");
    if (existing) {
      existing.focus();
      return;
    }
    Zotero.getMainWindow()?.openDialog?.(
      "chrome://gloss/content/settings.html",
      "gloss-settings",
      "chrome,centerscreen,resizable,dialog=no,width=780,height=860",
    );
  }

  launchURL(url: string): void {
    if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) Zotero.launchURL(url);
  }

  async openPage(ref: PaperRef, pageNumber: number): Promise<void> {
    const ctx = this.context.get();
    const att =
      ctx?.attachmentID && ctx.ref.libraryID === ref.libraryID && ctx.ref.itemKey === ref.itemKey
        ? Zotero.Items.get(ctx.attachmentID)
        : await getMainAttachment(getItem(ref));
    if (!att) return;
    const reader = await ensureReader(att.id);
    selectReaderTab(reader);
    await navigateToPage(reader, Math.max(0, pageNumber - 1));
  }

  async openAnnotation(libraryID: number, key: string): Promise<void> {
    const ann = resolveAnnotation(key, libraryID);
    if (!ann?.parentID) return;
    await Zotero.Reader.open(ann.parentID, { annotationID: ann.key });
  }

  private currentReader(): ZoteroReader | null {
    const ctx = this.context.get();
    return ctx?.attachmentID ? findReader(ctx.attachmentID) : null;
  }

  async startRegionAsk(reader?: ZoteroReader): Promise<void> {
    const activeReader = reader || this.currentReader();
    if (!activeReader || !this.win) return;
    this.card?.close();
    try {
      const sel = await selectRegion(this.win, activeReader);
      if (!sel) return;
      await this.openRegion(activeReader, sel);
    } catch (e: unknown) {
      Zotero.logError(e);
      try {
        const msg =
          typeof e === "object" &&
          e !== null &&
          "message" in e &&
          (e as { message?: unknown }).message
            ? (e as { message: unknown }).message
            : e || "截图失败";
        showNotice(`框图提问 · ${BRAND_ZH}`, String(msg), 3500);
      } catch {
        // ignore notification errors
      }
    }
  }

  private async openRegion(reader: ZoteroReader, sel: SelectedRegion): Promise<void> {
    if (!this.win) return;
    const img = await renderRegion(reader, sel.pageIndex, sel.rect);
    this.card?.open(`框图提问 · ${BRAND_ZH}`, {
      left: sel.screen.left,
      top: sel.screen.top,
      bottom: sel.screen.bottom,
    });
    this.quick.startImage(reader.itemID, img);
  }

  /** Context menu on an existing image annotation. */
  async askImageAnnotation(reader: ZoteroReader, key: string): Promise<void> {
    const item = Zotero.Items.get(reader.itemID);
    if (!item) return;
    const ann = Zotero.Items.getByLibraryAndKey(item.libraryID, key) || null;
    if (!ann?.annotationPosition) return;
    try {
      const pos = JSON.parse(ann.annotationPosition) as {
        pageIndex?: number;
        rects?: number[][];
      };
      if (typeof pos.pageIndex !== "number") throw new Error("图片批注缺少页码");
      const img = await renderRegion(reader, pos.pageIndex, pos.rects?.[0]);
      this.card?.open(`图片批注 · ${BRAND_ZH}`, null);
      this.quick.startImage(reader.itemID, img, key);
    } catch (e) {
      Zotero.logError(e);
    }
  }

  /** For the chat panel's 📷 button: capture a region of the active PDF reader. */
  async captureRegion(): Promise<RenderedRegion | null> {
    const reader = this.currentReader();
    if (!reader || !this.win) return null;
    const sel = await selectRegion(this.win, reader);
    if (!sel) return null;
    return renderRegion(reader, sel.pageIndex, sel.rect);
  }

  private quoteInPanel(text: string, pageLabel: string): void {
    const ctx = this.context.get();
    if (!ctx) return;
    this.panel?.show();
    globalEvents.emit({ type: "insert-quote", ...ctx.ref, text, pageLabel });
  }

  /** Called from the reader selection popup. */
  runQuickAction(
    reader: ZoteroReader,
    action: QuickAction | "ask" | "quote",
    sel: Selection,
    anchor: DOMRect | null,
  ): void {
    if (action === "quote") {
      this.quoteInPanel(sel.text, sel.pageLabel || "");
      return;
    }
    const a =
      action === "ask" ? ({ id: "ask", label: "问 AI", mode: "ask", prompt: "" } as const) : action;
    // Translations get a card sized to the text instead of the remembered chat-card size
    this.card?.open(
      `${a.label} · ${BRAND_ZH}`,
      anchor ? { left: anchor.left, top: anchor.top, bottom: anchor.bottom } : null,
      a.mode === "translate" ? { fitText: sel.text.length } : undefined,
    );
    void this.quick.start(a, reader.itemID, sel).catch((e) => Zotero.logError(e));
  }
}

// Expose for chat.html / settings.html (chrome pages) and bootstrap.js
const addon = new GlossAddon();
Zotero.Gloss = addon;
export type { GlossAddon };
