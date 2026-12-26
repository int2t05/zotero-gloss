import { selectedWriteTools, writeToolLabels } from "../../shared/tool-access";
import { getSettings } from "../platform/config";
import { annotationTools } from "../annotation/annotation-tools";
import { navigationTools } from "../platform/navigation-tools";
import type { Tool, ToolContext } from "./common";
import { libraryTools } from "./library/library-tools";
import { memoryTools } from "../memory/memory-tools";
import { paperTools } from "../pdf/paper-tools";
import { visionTools } from "../pdf/vision-tools";
import { webTools } from "./web/web-tools";

export { localTools } from "./local/local-tools";
export type { ToolContext } from "./common";

export type Toolset = (ctx: ToolContext) => readonly Tool[];

const builtins: readonly Toolset[] = [
  paperTools,
  visionTools,
  annotationTools,
  navigationTools,
  libraryTools,
  memoryTools,
  webTools,
];

const readTools = new Set([
  "paper_overview",
  "paper_search",
  "paper_read",
  "view_page_image",
  "get_annotations",
  "search_annotations",
  "go_to_page",
  "library_search",
  "memory_read",
  "web_search",
  "web_fetch",
  "arxiv_search",
  "arxiv_read",
  "scholar_search",
  "read",
]);

function canExecute(name: string, ctx: ToolContext): boolean {
  if (readTools.has(name)) return true;
  if (ctx.sharedAttachmentID !== undefined || !Object.hasOwn(writeToolLabels, name)) return false;
  const { turbo, writeTools } = getSettings();
  return turbo === true || selectedWriteTools(writeTools).includes(name);
}

export function buildTools(ctx: ToolContext, extras: readonly Toolset[] = []): Tool[] {
  const tools = new Map<string, Tool>();
  for (const toolset of [...builtins, ...extras]) {
    for (const tool of toolset(ctx)) {
      if (tools.has(tool.name)) throw new Error(`工具名称重复：${tool.name}`);
      const { name } = tool;
      tools.set(name, {
        ...tool,
        async execute(...args) {
          if (!canExecute(name, ctx))
            throw new Error("工具未授权：" + name + "。请检查 Gloss 设置中的工具写入权限。");
          return tool.execute(...args);
        },
      });
    }
  }
  return [...tools.values()];
}
