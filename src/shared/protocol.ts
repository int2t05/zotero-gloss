/**
 * Core ↔ Web 共享协议契约。
 * 仅存放类型定义与无运行时依赖的展示元数据，供 `src/core/` 与 `src/web/` 共同复用。
 */
import type { PaperContext } from "../core/platform/context";
import type { QuickAction, Settings, WebMcpConfig } from "../core/platform/config";
import type { GlobalEvent } from "../core/platform/events";
import type { ModelInfo } from "../core/runtime/llm";
import type { AnnotationInfo } from "../core/annotation/annotate";
import type { PaperRef } from "../core/pdf/paper";
import type { QuickJob, Selection } from "../core/selection/quick";
import type { SessionExportOptions } from "../core/sessions/export";
import type { PredictionJob } from "../core/sessions/prediction";
import type { SessionRuntime } from "../core/sessions/sessions";
import type { ListSessionsQuery, SessionMeta } from "../core/sessions/store";
import type { RenderedRegion } from "../core/pdf/vision";
import type { AgyPluginStatus } from "../core/runtime/agents/agy";
import type { CliProviderId, DiscoveredCliModel } from "../core/runtime/agents/providers";
import type { CliStatus } from "../core/runtime/agents/runner";
import type { WorkspaceInfo } from "../core/runtime/agents/workspace";
import type { Suggestions } from "./chat-suggestions";

export type { AnnotationInfo };

/** 最小可订阅事件源契约，与 `Emitter<T>` 结构兼容。 */
export interface Subscribable<T = unknown> {
  on(fn: (data: T) => void): () => void;
}

/** 仅保留只读属性与常用方法的阅读数据接口。 */
export interface ReadingApi {
  page(number?: number): Promise<{ text: string; number: number; total: number }>;
  annotations(): Promise<AnnotationInfo[]>;
  edit(key: string, previous: string, comment: string): Promise<void>;
  remove(keys: string[]): Promise<boolean>;
}

/** 会话管理契约（替代直接暴露核心 `SessionManager` 类）。 */
export interface SessionsApi {
  listAll(opts?: ListSessionsQuery): Promise<SessionMeta[]>;
  removeMany(ids: readonly string[]): Promise<number>;
  removeEmpty(): Promise<number>;
  exportMarkdown(ids: readonly string[], opts?: SessionExportOptions): Promise<number>;
  predict(ref: PaperRef, id: string | null, model: string, prefix: string): PredictionJob | null;
  list(ref: PaperRef): Promise<SessionMeta[]>;
  create(ref: PaperRef, opts?: { activate?: boolean }): Promise<SessionMeta>;
  activeSessionId(ref: PaperRef, createIfMissing?: boolean): Promise<string | null>;
  setActive(ref: PaperRef, id: string): Promise<void>;
  open(id: string): Promise<SessionRuntime>;
  rename(id: string, title: string): Promise<void>;
  remove(id: string): Promise<void>;
}

/** 选区与框图快捷任务接口。 */
export interface QuickApi {
  readonly changes: Subscribable<QuickJob | null>;
  readonly job: QuickJob | null;
  copyText(jobId: number, text: string): boolean;
  saveAsAnnotation(
    markdown: string,
    expectedId?: number,
    role?: string,
    labels?: string,
  ): Promise<string | null>;
  runImage(prompt: string): Promise<void>;
  retranslate(jobId: number, language: string): void;
  stopTranslation(): void;
  saveImage(jobId: number): Promise<void>;
  submitAsk(question: string): Promise<void>;
  cancel(): void;
}

/** 图片快捷动作项。 */
export interface ImageActionItem {
  id: string;
  label: string;
  prompt: string;
}

/** CLI Agent 与工作区管理接口（供设置页调用）。 */
export interface CliApi {
  detect(provider: CliProviderId): Promise<CliStatus>;
  presets(provider: CliProviderId): DiscoveredCliModel[];
  refreshAgyModels(): Promise<DiscoveredCliModel[]>;
  agyStatus(): Promise<AgyPluginStatus>;
  installAgy(): Promise<string>;
  uninstallAgy(): Promise<void>;
  workspaceRoot(): string;
  defaultWorkspaceRoot(): string;
  listWorkspaces(): Promise<WorkspaceInfo[]>;
  reveal(dir?: string): void | Promise<void>;
  removeWorkspace(dir: string): void | Promise<void>;
  cleanOrphans(): number | Promise<number>;
  pruneAttachments(days?: number): number | Promise<number>;
}

/** 模型连接与单模型连通性检测结果。 */
export interface ModelTestResult {
  ok: boolean;
  message: string;
}

export interface ConnectionTestResult extends ModelTestResult {
  remoteModels: string[];
}

/** `Zotero.Gloss` 对 Web UI（`chat.html`、`settings.html`、`sessions.html`、`quick`）暴露的稳定契约。 */
export interface GlossApi {
  readonly pluginID: string;
  readonly version: string;
  readonly events: Subscribable<GlobalEvent>;
  readonly context: {
    readonly changes: Subscribable<PaperContext | null>;
    last(): PaperContext | null;
    get(): PaperContext | null;
    suggestions(context: PaperContext): Suggestions;
  };
  openSessions(): void;
  openSession(id: string): Promise<boolean>;
  readonly sessions: SessionsApi;
  readonly reading: ReadingApi;
  readonly quick: QuickApi;
  readonly cli: CliApi;

  readingDefaults(): {
    outline: Pick<Settings, "outlineWidth" | "outlineVisible">;
    annotations: Pick<Settings, "annotationTag" | "annotationColor" | "readingColors">;
    actions: { quickActions: QuickAction[] };
  };
  getWebMcpDraft(): WebMcpConfig;
  applyWebMcpDraft(draft: WebMcpConfig): void;
  minerCacheBytes(): Promise<number>;
  clearParsedPdfs(): Promise<void>;
  getSettings(mode?: "draft"): Settings;
  saveSettings(patch: Partial<Settings>): void;
  listModels(override?: Partial<Settings>): ModelInfo[];
  testConnection(): Promise<ConnectionTestResult>;
  fetchRemoteModels(): Promise<string[]>;
  testModel(id: string): Promise<ModelTestResult>;
  imageActions(): ImageActionItem[];

  togglePanel(): void;
  toggleOutline(): void;
  openSettings(): void;
  launchURL(url: string): void;
  openPage(ref: PaperRef, pageNumber: number): Promise<void>;
  openAnnotation(libraryID: number, key: string): Promise<void>;
  captureRegion(): Promise<RenderedRegion | null>;
  runQuickAction(
    reader: ZoteroReader,
    action: QuickAction | "ask" | "quote",
    sel: Selection,
    anchor: DOMRect | null,
  ): void;
}
