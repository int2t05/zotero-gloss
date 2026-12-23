/**
 * 设置页模型来源定义（DeepSeek API 与各 CLI Agent）。
 */
export type SourceId = "deepseek" | "claude-code" | "codex" | "agy";

export interface SourceDef {
  id: SourceId;
  label: string;
  sub: string;
  enabledKey?: string;
  pathKey?: string;
  modelsKey?: string;
  bin?: string;
  modelsHint?: string;
}

export const SOURCES: readonly [SourceDef, ...SourceDef[]] = [
  { id: "deepseek", label: "DeepSeek API", sub: "API Key · 按量计费" },
  {
    id: "claude-code",
    label: "Claude Code",
    sub: "claude CLI · 使用其登录账号",
    enabledKey: "cliClaudeEnabled",
    pathKey: "cliClaudePath",
    modelsKey: "cliClaudeModels",
    bin: "claude",
    modelsHint: "传给 claude --model，例如 sonnet, opus, haiku 或完整模型 ID",
  },
  {
    id: "codex",
    label: "Codex",
    sub: "codex CLI · 使用其登录账号",
    enabledKey: "cliCodexEnabled",
    pathKey: "cliCodexPath",
    modelsKey: "cliCodexModels",
    bin: "codex",
    modelsHint: "传给 codex -m，例如 gpt-5.5；留空则只用 Codex 配置中的默认模型",
  },
  {
    id: "agy",
    label: "Antigravity",
    sub: "agy CLI · 使用其登录账号",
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
