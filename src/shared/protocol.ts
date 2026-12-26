/**
 * Core ↔ Web 共享协议契约。
 * 仅存放类型定义与无运行时依赖的展示元数据，供 `src/core/` 与 `src/web/` 共同复用。
 */
import type { PaperContext } from "../core/context";
import type { QuickAction, Settings, WebMcpConfig } from "../core/config";
import type { GlobalEvent } from "../core/events";
import type { ModelInfo } from "../core/llm";
import type { AnnotationInfo, PaperRef } from "../core/paper";
import type { QuickJob, Selection } from "../core/quick";
import type { SessionRuntime } from "../core/sessions";
import type { SessionMeta } from "../core/store";
import type { RenderedRegion } from "../core/vision";
import type { AgyPluginStatus } from "../core/agents/agy";
import type { CliProviderId, DiscoveredCliModel } from "../core/agents/providers";
import type { CliStatus } from "../core/agents/runner";
import type { WorkspaceInfo } from "../core/agents/workspace";

export type { AnnotationInfo };

/** 结论来源标识（auto = 后台自动摘要，agent = 工具/Agent 显式记录）。 */
export type ConclusionSource = "auto" | "agent";

export const CONCLUSION_SOURCE_META: Record<
  ConclusionSource | "legacy",
  { label: string; title: string }
> = {
  auto: {
    label: "自动摘要",
    title: "由后台模型自动总结；新一轮对话后可能更新，点击「重新生成」可立即刷新",
  },
  agent: {
    label: "已记录",
    title: "由工具 / Agent 显式记录，后台自动摘要不会静默覆盖；点击「重新生成」可手动刷新",
  },
  legacy: {
    label: "会话结论",
    title: "历史版本保存的会话结论，未记录来源",
  },
};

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

/** `Zotero.Gloss` 对 Web UI（`chat.html`、`settings.html`、`quick`）暴露的稳定契约。 */
export interface GlossApi {
  readonly pluginID: string;
  readonly version: string;
  readonly events: Subscribable<GlobalEvent>;
  readonly context: {
    readonly changes: Subscribable<PaperContext | null>;
    get(): PaperContext | null;
  };
  readonly sessions: SessionsApi;
  readonly reading: ReadingApi;
  readonly quick: QuickApi;
  readonly cli: CliApi;

  readingDefaults(): {
    layout: Pick<
      Settings,
      "readingStyle" | "readingSize" | "readingLeading" | "readingSpacing" | "readingWidth"
    >;
    outline: Pick<
      Settings,
      "outlineSide" | "outlineX" | "outlineY" | "outlineWidth" | "outlineVisible"
    >;
    annotations: Pick<Settings, "annotationTag" | "annotationColor" | "readingColors">;
    actions: { quickActions: QuickAction[] };
  };
  getWebMcpDraft(): WebMcpConfig;
  applyWebMcpDraft(draft: WebMcpConfig): void;
  minerCacheBytes(): Promise<number>;
  clearParsedPdfs(): Promise<void>;
  getSettings(): Settings;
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
    reader: any,
    action: QuickAction | "ask" | "quote",
    sel: Selection,
    anchor: DOMRect | null,
  ): void;
}
