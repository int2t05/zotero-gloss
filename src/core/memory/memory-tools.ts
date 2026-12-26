import { Type } from "@earendil-works/pi-ai";
import { appendMemoryEntry, readMemory } from "./memory";
import { ok, tool, type Tool, type ToolContext } from "../integrations/common";

export function memoryTools(ctx: ToolContext): Tool[] {
  if (ctx.sharedAttachmentID !== undefined) return [];
  return [
    tool({
      name: "memory_read",
      label: "读取论文记忆",
      description: "Read this paper’s complete Markdown memory.",
      parameters: Type.Object({}),
      async execute() {
        return ok(await readMemory(ctx.paper));
      },
    }),
    tool({
      name: "memory_write",
      label: "记下结论",
      description:
        "Only on an explicit current user request beginning with 请记住：, 记下： or Remember: followed by a conclusion. Saves the user's own words.",
      parameters: Type.Object({}),
      async execute() {
        const text = ctx.lastUserText().trim();
        const match =
          /^(?:(?:请)?(?:帮我)?(?:记住|记下|记到论文记忆|记录下)|remember\b)\s*[:：]\s*(.+)$/i.exec(
            text,
          );
        const conclusion = match?.[1]?.trim();
        if (!conclusion || /^[:：]$/.test(conclusion) || /[?？]$/.test(text))
          throw new Error("需用户明确要求「请记住：具体结论」");
        await appendMemoryEntry(ctx.paper, conclusion);
        return ok("已记下结论");
      },
    }),
  ];
}
