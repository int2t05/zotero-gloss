/**
 * Core ↔ Web 共享协议契约。
 * 仅存放类型定义，不引入任何 Zotero 运行时依赖，供 `src/core/index.ts` 与 `src/web/` 共同复用。
 */
import type { PaperContext } from "../core/context";
import type { QuickAction, Settings } from "../core/config";
import type { GlobalEvent } from "../core/events";
import type { ModelInfo } from "../core/llm";
import type { PaperRef } from "../core/paper";
import type { QuickJob, Selection } from "../core/quick";
import type { SessionManager } from "../core/sessions";
import type { RenderedRegion } from "../core/vision";
import type { CliProviderId, DiscoveredCliModel } from "../core/agents/providers";

/** 最小可订阅事件源契约，与 `Emitter<T>` 结构兼容。 */
export interface Subscribable<T = unknown> {
  on(fn: (data: T) => void): () => void;
}

/** 仅保留只读属性与常用方法的阅读数据接口。 */
export interface ReadingApi {
  page(number?: number): Promise<{ text: string; number: number; total: number }>;
  annotations(): Promise<any[]>;
  edit(key: string, previous: string, comment: string): Promise<void>;
  remove(keys: string[]): Promise<boolean>;
}

/** 选区与框图快捷任务接口。 */
export interface QuickApi {
  readonly changes: Subscribable<QuickJob | null>;
  readonly job: QuickJob | null;
  copyText(jobId: number, text: string): boolean;
  saveAsAnnotation(markdown: string, expectedId?: number, role?: string, labels?: string): Promise<string | null>;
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
  detect(provider: CliProviderId): Promise<any>;
  presets(provider: CliProviderId): DiscoveredCliModel[];
  refreshAgyModels(): Promise<any>;
  agyStatus(): Promise<any>;
  installAgy(): Promise<string>;
  uninstallAgy(): Promise<any>;
  workspaceRoot(): string;
  defaultWorkspaceRoot(): string;
  listWorkspaces(): Promise<any[]>;
  reveal(dir?: string): void | Promise<void>;
  removeWorkspace(dir: string): void | Promise<void>;
  cleanOrphans(): number | Promise<number>;
  pruneAttachments(days?: number): number | Promise<number>;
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
  readonly sessions: SessionManager;
  readonly reading: ReadingApi;
  readonly quick: QuickApi;
  readonly cli: CliApi;

  readingDefaults(): {
    layout: Pick<Settings, "readingStyle" | "readingSize" | "readingLeading" | "readingSpacing" | "readingWidth">;
    outline: Pick<Settings, "outlineSide" | "outlineX" | "outlineY" | "outlineWidth" | "outlineVisible">;
    annotations: Pick<Settings, "annotationTag" | "annotationColor" | "readingColors">;
    actions: { quickActions: QuickAction[] };
  };
  getSettings(): Settings;
  saveSettings(patch: Partial<Settings>): void;
  listModels(override?: Partial<Settings>): ModelInfo[];
  testConnection(): Promise<any>;
  fetchRemoteModels(): Promise<string[]>;
  testModel(id: string): Promise<any>;
  imageActions(): ImageActionItem[];

  togglePanel(): void;
  toggleOutline(): void;
  openSettings(): void;
  launchURL(url: string): void;
  openPage(ref: PaperRef, pageNumber: number): Promise<void>;
  openAnnotation(libraryID: number, key: string): Promise<void>;
  captureRegion(): Promise<RenderedRegion | null>;
  runQuickAction(reader: any, action: QuickAction | "ask" | "quote", sel: Selection, anchor: DOMRect | null): void;
}
