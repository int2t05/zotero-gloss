import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type, type Api, type Model, type TSchema } from "@earendil-works/pi-ai";
import { getItem, resolveItemKey, type PaperRef } from "../pdf/paper";

export const itemKeyParam = Type.Optional(
  Type.String({
    description: "Zotero item key of another library paper. Omit for the current paper.",
  }),
);

export interface ToolContext {
  /** The paper this session belongs to. */
  paper: PaperRef;
  /** 临时只读 MCP 连接限定到所选附件。 */
  sharedAttachmentID?: number;
  currentAttachment?(): ZoteroItem | null;
  sessionId: string;
  /** Text of the latest user message (helps search query understanding). */
  lastUserText(): string;
  /** The session's current model (to know whether it can see images). */
  currentModel(): Model<Api> | null;
  /** Notify UI about side effects (annotation created, etc.). */
  notify(event: { type: string; [k: string]: unknown }): void;
}

export type Tool = AgentTool<TSchema, unknown>;

/** Identity helper so tool params are inferred from the schema. */
export function tool<T extends TSchema, D = unknown>(def: AgentTool<T, D>): Tool {
  return def as unknown as Tool;
}

export function ok(text: string, details: unknown = {}): AgentToolResult<unknown> {
  return { content: [{ type: "text", text }], details };
}

export function clip(s: string, n: number): string {
  const text = String(s ?? "");
  return text.length > n ? text.slice(0, n) + "…" : text;
}

/** 解析工具目标论文或当前活动附件，统一处理只读共享附件边界校验。 */
export function resolvePaperItem(ctx: ToolContext, itemKey?: string): ZoteroItem {
  if (ctx.sharedAttachmentID) {
    if (itemKey && itemKey !== ctx.paper.itemKey) throw new Error("只允许读取当前论文");
    const attachment = Zotero.Items.get(ctx.sharedAttachmentID);
    if (
      !attachment ||
      attachment.deleted ||
      attachment.libraryID !== ctx.paper.libraryID ||
      (attachment.parentItem || attachment).key !== ctx.paper.itemKey
    )
      throw new Error("附件已变化");
    return attachment;
  }
  const item = itemKey ? resolveItemKey(itemKey, ctx.paper.libraryID) : getItem(ctx.paper);
  if (!item)
    throw new Error(
      itemKey
        ? `找不到条目 ${itemKey}，请先用 library_search 获取正确的 item_key`
        : "当前文献不存在",
    );
  if (!itemKey || itemKey === ctx.paper.itemKey) {
    const attachment = ctx.currentAttachment?.();
    if (
      attachment &&
      !attachment.deleted &&
      attachment.libraryID === item.libraryID &&
      (attachment.parentItem || attachment).key === item.key
    )
      return attachment;
  }
  return item;
}

/** Parse "3", "3-5", "3,5,7" (1-based) into 0-based page indices. */
export function parsePages(spec: string, total: number): number[] {
  const out = new Set<number>();
  for (const part of String(spec)
    .split(/[,，\s]+/)
    .filter(Boolean)) {
    const m = part.match(/^(\d+)\s*[-–~]\s*(\d+)$/);
    if (m) {
      const a = Math.max(1, Number(m[1]));
      const b = Math.min(total, Number(m[2]));
      for (let p = a; p <= b && out.size < 60; p++) out.add(p - 1);
    } else if (/^\d+$/.test(part)) {
      const p = Number(part);
      if (p >= 1 && p <= total) out.add(p - 1);
    }
  }
  return [...out].sort((a, b) => a - b);
}
