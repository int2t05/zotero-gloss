import { Type } from "@earendil-works/pi-ai";
import { getMainAttachment } from "./paper";
import { ensureReader } from "../platform/reader-utils";
import {
  describeImage,
  fractionToRect,
  getPageView,
  modelSupportsImages,
  renderRegion,
  toImageContent,
} from "./vision";
import {
  itemKeyParam,
  ok,
  resolvePaperItem,
  tool,
  type Tool,
  type ToolContext,
} from "../integrations/common";

export function visionTools(ctx: ToolContext): Tool[] {
  const view = tool({
    name: "view_page_image",
    label: "查看页面图像",
    description:
      "Look at a rendered image of a PDF page or part of it — use it for figures, tables, equations, diagrams or layout that plain text cannot convey. Find the page first (e.g. paper_search 'Figure 3'). Optionally crop with `region` (fractions of the page, origin top-left). `question` says what to look for.",
    parameters: Type.Object({
      page: Type.Integer({
        minimum: 1,
        description: "1-based page number",
      }),
      region: Type.Optional(
        Type.Object(
          {
            x: Type.Number({ description: "left, 0–1" }),
            y: Type.Number({ description: "top, 0–1" }),
            w: Type.Number({ description: "width, 0–1" }),
            h: Type.Number({ description: "height, 0–1" }),
          },
          { description: "Crop box as fractions of the page, e.g. top half = {x:0,y:0,w:1,h:0.5}" },
        ),
      ),
      question: Type.Optional(
        Type.String({ description: "What you want to find out from the image" }),
      ),
      item_key: itemKeyParam,
    }),
    executionMode: "sequential",
    async execute(_id, p, signal) {
      const target = resolvePaperItem(ctx, p.item_key);
      const attachment = await getMainAttachment(target);
      if (!attachment?.isPDFAttachment?.()) throw new Error("只能查看 PDF 附件的页面图像");
      const pageIndex = p.page - 1;
      const reader = await ensureReader(attachment.id);
      const rect = p.region ? fractionToRect(await getPageView(reader, pageIndex), p.region) : null;
      const img = await renderRegion(reader, pageIndex, rect, 1600);
      const what = `page ${img.pageLabel}${rect ? " (cropped)" : ""}, ${img.width}×${img.height}px`;
      if (modelSupportsImages(ctx.currentModel())) {
        return {
          content: [{ type: "text", text: `Rendered image of ${what}:` }, toImageContent(img)],
          details: { page: img.pageLabel, width: img.width, height: img.height },
        };
      }
      // Text-only model: let a vision model look and report back.
      const description = await describeImage(
        img,
        p.question || "Describe this region of the paper in detail.",
        signal,
      );
      return ok(
        `[Your model cannot see images; a vision model looked at ${what} and reports:]\n\n${description}`,
        {
          page: img.pageLabel,
          described: true,
        },
      );
    },
  });
  return [view];
}
