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

export function buildTools(ctx: ToolContext, extras: readonly Toolset[] = []): Tool[] {
  const tools = new Map<string, Tool>();
  for (const toolset of [...builtins, ...extras]) {
    for (const tool of toolset(ctx)) {
      if (tools.has(tool.name)) throw new Error(`工具名称重复：${tool.name}`);
      tools.set(tool.name, tool);
    }
  }
  return [...tools.values()];
}
