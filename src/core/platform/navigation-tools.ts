import { Type } from "@earendil-works/pi-ai";
import { getMainAttachment } from "../pdf/paper";
import { ok, resolvePaperItem, tool, type Tool, type ToolContext } from "../integrations/common";
import { ensureReader, navigateToPage, selectReaderTab } from "./reader-utils";

/** 暴露阅读器页码跳转工具。 */
export function navigationTools(ctx: ToolContext): Tool[] {
  const goToPage = tool({
    name: "go_to_page",
    label: "跳转页面",
    description: "Scroll the PDF reader of the current paper to a page so the user can see it.",
    parameters: Type.Object({ page: Type.Integer({ minimum: 1, description: "1-based page" }) }),
    async execute(_id, p) {
      const att = await getMainAttachment(resolvePaperItem(ctx));
      if (!att) throw new Error("没有可打开的附件");
      const reader = await ensureReader(att.id);
      selectReaderTab(reader);
      await navigateToPage(reader, Math.max(0, p.page - 1));
      return ok(`Reader moved to page ${p.page}.`);
    },
  });

  return [goToPage];
}
