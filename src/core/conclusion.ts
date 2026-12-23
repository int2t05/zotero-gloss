/**
 * 会话结论（Conclusion）的纯逻辑辅助：来源标识、防静默覆盖判定、提示词构建与响应解析。
 * 无 Zotero 运行时依赖，供 `sessions.ts`、`library-tools.ts`、UI 与 `node --test` 共用。
 */
// 使用 .ts 后缀以兼容 node --test 直接加载
import { extractJson } from "./outline-schema.ts";

export type ConclusionSource = "auto" | "agent";

export const CONCLUSION_SOURCE_META: Record<ConclusionSource | "legacy", { label: string; title: string }> = {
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

/** 复用既有 kv 表记录结论来源，避免新增 SQLite schema 迁移。 */
export function conclusionSourceKey(sessionId: string): string {
  return `conclusionSource:${sessionId}`;
}

export function normalizeConclusionSource(raw: string | null | undefined): ConclusionSource | null {
  if (raw === "auto" || raw === "agent") return raw;
  return null;
}

/** 仅当后台自动总结且已有 agent 显式记录的结论时跳过写入；用户手动「重新生成」(force=true) 可覆盖。 */
export function shouldSkipAutoConclusion(
  source: ConclusionSource | null | undefined,
  hasConclusion: boolean,
  force = false,
): boolean {
  return !force && hasConclusion && source === "agent";
}

/** 构建结论总结系统提示词：强约束 LaTeX 定界符、JSON 双反斜杠转义、输出语言与页码链接格式。 */
export function buildConclusionSystemPrompt(replyLanguage?: string): string {
  const lang = (replyLanguage || "").trim();
  const langRule = lang
    ? `Use the conversation's language (default to ${lang} if mixed or unclear) for both "title" and "conclusion".`
    : `Use the conversation's language for both "title" and "conclusion".`;
  return [
    "You summarize a conversation between a user and an AI reading assistant about an academic paper.",
    'Return ONLY a JSON object (no prose outside JSON): {"title": "<short session title, ≤ 20 chars>", "conclusion": "<2-6 concise bullet points separated by \\n- ... capturing the questions asked and the answers/insights reached; include concrete facts, numbers and page refs>"}.',
    `- Language: ${langRule}`,
    "- Page references: use `[p. N](page:N)` (e.g. `[p. 3](page:3)`).",
    "- Math & LaTeX: wrap EVERY mathematical expression, subscript, superscript, Greek letter, or symbol in inline `$...$` (e.g. `$X_{1\\times n}$`, `$\\alpha$`) or display `$$...$$` when needed. NEVER leave bare LaTeX fragments such as `_{...}`, `^{...}`, or `\\times` outside `$...$`.",
    '- JSON escaping: properly double-escape all backslashes inside JSON strings (e.g. write `\\\\times`, `\\\\alpha`, `\\\\frac{a}{b}`, and `\\n- ` for bullets).',
    "- If an existing conclusion is given, update and merge it cleanly without losing verified points.",
  ].join("\n");
}

export interface ParsedConclusion {
  title?: string;
  conclusion?: string;
}

/** 复用 outline-schema 的 extractJson 解析模型输出，容忍代码围栏、前后说明文字与尾逗号。 */
export function parseConclusionResponse(raw: string): ParsedConclusion {
  const json = extractJson(raw);
  if (!json || typeof json !== "object") return {};
  const result: ParsedConclusion = {};
  if (typeof json.conclusion === "string" && json.conclusion.trim()) {
    result.conclusion = json.conclusion.trim();
  }
  if (typeof json.title === "string" && json.title.trim()) {
    result.title = json.title.trim().slice(0, 40);
  }
  return result;
}
