import "./polyfill-install";
import { disposePolyfills, installPolyfills } from "./polyfill";
import {
  readingDefaults,
  getSettings,
  saveSettings,
  type QuickAction,
  type Settings,
} from "./config";
import { ReadingAccess } from "./reading-access";
import { ContextTracker } from "./context";
import { globalEvents } from "./events";
import { fetchRemoteModels, listModels, testConnection, testModel } from "./llm";
import {
  agyPluginStatus,
  installAgyPlugin,
  refreshAgyModels,
  uninstallAgyPlugin,
} from "./agents/agy";
import { detectCli, disposeCliProcesses } from "./agents/runner";
import { CLI_PRESET_MODELS, type CliProviderId } from "./agents/providers";
import * as workspaces from "./agents/workspace";
import { getItem, getMainAttachment, resolveAnnotation, type PaperRef } from "./paper";
import { saveImageAnnotation, saveSelectionAsHighlight } from "./annotate";
import { IMAGE_ACTIONS, QuickService, type Selection } from "./quick";
import { ensureReader, navigateToPage, selectReaderTab } from "./reader-utils";
import { SessionManager } from "./sessions";
import { closeStore, openStore } from "./store";
import { ChatPanel } from "./ui/panel";
import { OutlineService } from "./outline";
import { OutlineGutter } from "./ui/outline/index";
import { QuickCard } from "./ui/quickcard";
import {
  injectToolbarIntoOpenReaders,
  registerReaderHooks,
  removeToolbarFromReaders,
} from "./ui/reader-hooks";
import { registerDevEndpoint, unregisterDevEndpoint } from "./dev";
import { registerMcpEndpoint, unregisterMcpEndpoint } from "./mcp/bridge";
import { cancelRegionSelect, selectRegion, type SelectedRegion } from "./ui/region-select";
import { BRAND, BRAND_ZH } from "./ui/mark";
import { getPageView, captureSdtRegion, renderRegion, type RenderedRegion } from "./vision";
import { getPageLabel, findReader } from "./reader-utils";
import type { GlossApi } from "../shared/protocol";

class GlossAddon implements GlossApi {
  readonly pluginID = __PLUGIN_ID__;
  readonly version = __PLUGIN_VERSION__;
  readonly events = globalEvents;
  readonly context = new ContextTracker();
  readonly sessions = new SessionManager(() => this.context.get());
  readonly reading = new ReadingAccess(this.context);
  readonly quick = new QuickService(this.sessions);
  readonly outline = new OutlineService();
  panel: ChatPanel | null = null;
  gutter: OutlineGutter | null = null;
  card: QuickCard | null = null;
  private win: any = null;
  private menuItems: Element[] = [];
  private injectTimer: any = null;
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
    this.context.start();
    this.unsubs.push(
      this.context.changes.on((ctx) => {
        cancelRegionSelect();
        this.quick.cancel();
        this.panel?.setTitle(ctx ? ctx.title : BRAND);
      }),
      this.quick.changes.on((job) => {
        if (!job) this.card?.close();
      }),
    );
    const win = Zotero.getMainWindow();
    if (win?.document?.readyState === "complete") this.onMainWindowLoad(win);
    // Warm up Antigravity's model catalog automatically if agy is enabled
    const s = getSettings();
    if (s.cliAgyEnabled && !s.cliAgyCatalog) {
      void refreshAgyModels().catch((e) => Zotero.debug(`[Gloss] agy models warmup: ${e}`));
    }
  }

  onMainWindowLoad(win: any): void {
    if (this.win === win) return;
    if (this.win) this.onMainWindowUnload(this.win);
    this.win = win;
    installPolyfills(win); // fills anything still missing if no other source window existed
    this.panel = new ChatPanel(win);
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
    this.gutter = new OutlineGutter(win, this.outline, this.context, {
      runQuickAction: (reader, action, sel, anchor) =>
        this.runQuickAction(reader, action, sel, anchor),
      askInPanel: (text, pageLabel) => this.quoteInPanel(text, pageLabel),
    });
    this.addMenu(win);
    win.addEventListener("keydown", this.onKey, true);
  }

  onMainWindowUnload(win: any): void {
    if (this.win !== win) return;
    win.removeEventListener("keydown", this.onKey, true);
    cancelRegionSelect();
    this.quick.cancel();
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

  private addMenu(win: any): void {
    const popup = win.document.getElementById("menu_ToolsPopup");
    if (!popup) return;
    const sep = win.document.createXULElement("menuseparator");
    const toggle = win.document.createXULElement("menuitem");
    toggle.setAttribute("label", `${BRAND} 聊天面板`);
    toggle.addEventListener("command", () => this.togglePanel());
    const outline = win.document.createXULElement("menuitem");
    outline.setAttribute("label", `${BRAND} 文章脉络`);
    outline.addEventListener("command", () => this.toggleOutline());
    const settings = win.document.createXULElement("menuitem");
    settings.setAttribute("label", `${BRAND} 设置…`);
    settings.addEventListener("command", () => this.openSettings());
    popup.append(sep, toggle, outline, settings);
    this.menuItems = [sep, toggle, outline, settings];
  }

  async shutdown(): Promise<void> {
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
    for (const w of Services.wm.getEnumerator("gloss:settings")) w.close();
    if (__DEV__) unregisterDevEndpoint();
    unregisterMcpEndpoint();
    disposePolyfills();
    await closeStore();
  }

  // ------------------------------------------------------------------ API used by the web UI

  readonly readingDefaults = readingDefaults;

  getSettings(): Settings {
    return getSettings();
  }

  saveSettings(patch: Partial<Settings>): void {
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

  openSettings(): void {
    const existing = Services.wm.getMostRecentWindow("gloss:settings");
    if (existing) {
      existing.focus();
      return;
    }
    Zotero.getMainWindow()?.openDialog(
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
    if (!ann) return;
    await Zotero.Reader.open(ann.parentID, { annotationID: ann.key });
  }

  private currentReader(): any {
    const ctx = this.context.get();
    return ctx?.attachmentID ? findReader(ctx.attachmentID) : null;
  }

  /** 阅读模式直接保存原生批注，无需截图、模型或提问卡。 */
  async annotateRegion(reader: any): Promise<void> {
    const win = this.win;
    if (!win) return;
    this.card?.close();
    let count = 0;
    try {
      const sel = await selectRegion(win, reader, true);
      if (sel?.mode !== "sdt") return;
      const att = Zotero.Items.get(reader.itemID);
      if (!att?.isEditable() || !att.isPDFAttachment()) throw new Error("当前 PDF 不允许批注");
      if (sel.rect.length === 4) {
        const pageView = await getPageView(reader, sel.pageIndex);
        const pageLabel = await getPageLabel(reader, sel.pageIndex);
        await saveImageAnnotation(att, { ...sel, pageLabel, pageView }, "");
        count++;
      } else {
        const passages = sel.passages || [];
        if (!passages.length) {
          if (
            win.confirm(
              "选区无法准确对应原文，未写入批注。请分开框选正文和图表。要保留本次选区用于复制、保存或提问吗？",
            )
          ) {
            await this.openRegion(reader, sel);
          }
          return;
        }
        const pages = [...new Set(passages.map((p) => p.position.pageIndex + 1))];
        if (
          passages.length > 1 &&
          !win.confirm(
            "将在 PDF 第 " +
              pages.join("、") +
              " 页分别高亮 " +
              passages.length +
              " 段原文。继续？",
          )
        )
          return;
        for (const passage of passages) {
          await saveSelectionAsHighlight(att, passage, "", undefined, {
            type: "highlight",
            tags: [],
          });
          count++;
        }
      }
      const notice = new Zotero.ProgressWindow({ closeOnClick: true });
      notice.changeHeadline(
        sel.rect.length ? "已保存局部图片批注" : "已保存 " + count + " 条文字高亮",
      );
      notice.show();
      notice.startCloseTimer(1600);
    } catch (e) {
      win.alert((count ? "已保存 " + count + " 条。 " : "") + String(e));
    }
  }

  async startRegionAsk(reader?: any): Promise<void> {
    reader = reader || this.currentReader();
    if (!reader || !this.win) return;
    this.card?.close();
    try {
      const sel = await selectRegion(this.win, reader);
      if (!sel) return;
      await this.openRegion(reader, sel);
    } catch (e: any) {
      Zotero.logError(e);
      try {
        const pw = new (Zotero as any).ProgressWindow({ closeOnClick: true });
        pw.changeHeadline(`框图提问 · ${BRAND_ZH}`);
        pw.addDescription(String(e?.message || e || "截图失败"));
        pw.show();
        pw.startCloseTimer(3500);
      } catch {
        // ignore notification errors
      }
    }
  }

  private async openRegion(reader: any, sel: SelectedRegion): Promise<void> {
    const win = this.win;
    if (!win) return;
    const img =
      sel.mode === "sdt"
        ? await captureSdtRegion(win, reader, sel)
        : await renderRegion(reader, sel.pageIndex, sel.rect);
    this.card?.open(`框图提问 · ${BRAND_ZH}`, {
      left: sel.screen.left,
      top: sel.screen.top,
      bottom: sel.screen.bottom,
    });
    this.quick.startImage(reader.itemID, img);
  }

  /** Context menu on an existing image annotation. */
  async askImageAnnotation(reader: any, key: string): Promise<void> {
    const ann = Zotero.Items.getByLibraryAndKey(Zotero.Items.get(reader.itemID).libraryID, key);
    if (!ann) return;
    try {
      const pos = JSON.parse(ann.annotationPosition);
      const img = await renderRegion(reader, pos.pageIndex, pos.rects?.[0]);
      this.card?.open(`图片批注 · ${BRAND_ZH}`, null);
      this.quick.startImage(reader.itemID, img, key);
    } catch (e) {
      Zotero.logError(e);
    }
  }

  /** For the chat panel's 📷 button: capture a region of the active reader (PDF or Reading Mode). */
  async captureRegion(): Promise<RenderedRegion | null> {
    const reader = this.currentReader();
    if (!reader || !this.win) return null;
    const sel = await selectRegion(this.win, reader);
    if (!sel) return null;
    return sel.mode === "sdt"
      ? captureSdtRegion(this.win, reader, sel)
      : renderRegion(reader, sel.pageIndex, sel.rect);
  }

  private quoteInPanel(text: string, pageLabel: string): void {
    const ctx = this.context.get();
    if (!ctx) return;
    this.panel?.show();
    globalEvents.emit({ type: "insert-quote", ...ctx.ref, text, pageLabel });
  }

  /** Called from the reader selection popup. */
  runQuickAction(
    reader: any,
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
