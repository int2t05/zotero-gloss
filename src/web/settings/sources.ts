import { API_LABEL } from "../../shared/api-models";
/**
 * 设置页模型来源定义（OpenAI 兼容 API 与各 CLI Agent）。
 */
export type SourceId = "deepseek" | "claude-code" | "codex" | "agy";

export interface SourceDef {
  id: SourceId;
  label: string;
  enabledKey?: "cliClaudeEnabled" | "cliCodexEnabled" | "cliAgyEnabled";
  pathKey?: "cliClaudePath" | "cliCodexPath" | "cliAgyPath";
  modelsKey?: "cliClaudeModels" | "cliCodexModels" | "cliAgyModels";
  bin?: string;
  modelsHint?: string;
}

export const SOURCES: readonly [SourceDef, ...SourceDef[]] = [
  { id: "deepseek", label: API_LABEL },
  {
    id: "claude-code",
    label: "Claude Code",
    enabledKey: "cliClaudeEnabled",
    pathKey: "cliClaudePath",
    modelsKey: "cliClaudeModels",
    bin: "claude",
    modelsHint: "传给 claude --model，例如 sonnet, opus, haiku 或完整模型 ID",
  },
  {
    id: "codex",
    label: "Codex",
    enabledKey: "cliCodexEnabled",
    pathKey: "cliCodexPath",
    modelsKey: "cliCodexModels",
    bin: "codex",
    modelsHint: "传给 codex -m，例如 gpt-5.5；留空则只用 Codex 配置中的默认模型",
  },
  {
    id: "agy",
    label: "Antigravity",
    enabledKey: "cliAgyEnabled",
    pathKey: "cliAgyPath",
    modelsKey: "cliAgyModels",
    bin: "agy",
    modelsHint: "传给 agy --model，可用 agy models 查看，例如 gemini-3.8-flash-medium",
  },
];

export function sourceOf(id: string): SourceId {
  const p = String(id || "").split(":")[0];
  return (SOURCES.some((s) => s.id === p) ? p : "deepseek") as SourceId;
}
