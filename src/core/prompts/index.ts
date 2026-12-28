/**
 * 系统提示词模块入口：桥接 Zotero 配置/文献元数据与分层提示词纯函数。
 */
import { getSettings } from "../platform/config";
import { getItem, paperMetadata, type PaperRef } from "../pdf/paper";
import { clip } from "../integrations/common";
import { assembleSystemPrompt, type SystemPromptInput } from "./sections";

export {
  assembleSystemPrompt,
  buildCliSystemPrompt,
  type PaperPromptContext,
  type SystemPromptInput,
} from "./sections";

export type SystemPromptCapabilities = Pick<
  SystemPromptInput,
  "sharedAttachment" | "turbo" | "writeTools" | "localTools"
>;

/** 构造当前论文的 Gloss 业务系统提示词（API 引擎与 CLI 引擎共用同一源）。 */
export function buildSystemPrompt(ref: PaperRef, capabilities?: SystemPromptCapabilities): string {
  const s = getSettings();
  const item = getItem(ref);
  const meta = item ? paperMetadata(item) : {};
  const title = meta["title"];
  const authors = meta["authors"];
  const year = meta["year"];
  const venue = meta["venue"];
  const doi = meta["DOI"];
  const abstract = meta["abstract"];
  return assembleSystemPrompt({
    paper: {
      itemKey: ref.itemKey,
      ...(title !== undefined ? { title } : {}),
      ...(authors !== undefined ? { authors } : {}),
      ...(year !== undefined ? { year } : {}),
      ...(venue !== undefined ? { venue } : {}),
      ...(doi !== undefined ? { DOI: doi } : {}),
      ...(abstract ? { abstract: clip(abstract, 2000) } : {}),
    },
    replyLanguage: s.replyLanguage,
    customSystemPrompt: s.customSystemPrompt,
    ...(capabilities?.sharedAttachment !== undefined
      ? { sharedAttachment: capabilities.sharedAttachment }
      : {}),
    ...(capabilities?.turbo !== undefined ? { turbo: capabilities.turbo } : {}),
    ...(capabilities?.writeTools !== undefined ? { writeTools: capabilities.writeTools } : {}),
    ...(capabilities?.localTools !== undefined ? { localTools: capabilities.localTools } : {}),
  });
}
