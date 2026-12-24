import {
  DEFAULT_QUICK_ACTIONS,
  normalizeQuickActions,
  type QuickAction,
} from "../shared/selection-toolbar";
export { DEFAULT_QUICK_ACTIONS, type QuickAction };
import { AI_ASSIST_TAG } from "../shared/reading-colors";

const PREFIX = "extensions.gloss.";

export interface Settings {
  minerEnabled: boolean;
  minerAuto: boolean;
  minerBaseUrl: string;
  minerKey: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  thinkingLevel: string;
  quickModel: string;
  extraModels: string;
  targetLanguage: string;
  replyLanguage: string;
  customSystemPrompt: string;
  maxReadChars: number;
  searchEngine: "deepseek" | "duckduckgo" | "tavily" | "brave" | "searxng";
  fetchEngine: "deepseek" | "local";
  tavilyKey: string;
  braveKey: string;
  searxngUrl: string;
  annotationColor: string;
  annotationTag: string;
  autoConclusion: boolean;
  /** Model for outline analysis ("" = quick model). */
  outlineModel: string;
  /** Thinking level for outline analysis (falls back to the next lower level the model supports). */
  outlineThinking: string;
  /** Outline navigator expanded (false = collapsed to the edge tab). */
  outlineVisible: boolean;
  /** Outline column width in px (the PDF view shrinks by this much). */
  outlineWidth: number;
  readingColors: string;
  readingStyle: "original" | "enhanced" | "focus";
  readingSize: number;
  readingLeading: number;
  readingSpacing: number;
  readingWidth: number;
  outlineSide: "left" | "right" | "floating";
  outlineX: number;
  outlineY: number;
  quickActions: QuickAction[];
  /** CLI agents (model ids "claude-code[:model]", "codex[:model]", "agy[:model]"). */
  cliClaudeEnabled: boolean;
  cliCodexEnabled: boolean;
  cliAgyEnabled: boolean;
  /** Executable paths ("" = search PATH and the login shell's PATH). */
  cliClaudePath: string;
  cliCodexPath: string;
  cliAgyPath: string;
  /** Extra model ids offered for each CLI, comma separated (the CLI's default model is always offered). */
  cliClaudeModels: string;
  cliCodexModels: string;
  cliAgyModels: string;
  /** Cached model catalogs discovered from DeepSeek /models and `agy models` (JSON). */
  deepseekCatalog: string;
  cliAgyCatalog: string;
  /** Don't load the CLIs' own user settings / MCP servers / hooks (Claude Code, Codex). */
  cliIsolateConfig: boolean;
  /** Antigravity execution mode ("auto" lets it call tools without prompts; "" = CLI default). */
  cliAgyMode: string;
  /** Workspace root for CLI agents ("" = <Zotero data dir>/gloss). */
  cliWorkspaceRoot: string;
}

const DEFAULTS: Omit<Settings, "quickActions"> = {
  minerEnabled: false,
  minerAuto: false,
  minerBaseUrl: "",
  minerKey: "",
  apiKey: "",
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-flash",
  thinkingLevel: "high",
  quickModel: "deepseek-flash",
  extraModels: "",
  targetLanguage: "简体中文",
  replyLanguage: "简体中文",
  customSystemPrompt: "",
  maxReadChars: 8000,
  searchEngine: "deepseek",
  fetchEngine: "deepseek",
  tavilyKey: "",
  braveKey: "",
  searxngUrl: "",
  annotationColor: "#a28ae5",
  annotationTag: AI_ASSIST_TAG,
  autoConclusion: true,
  outlineModel: "",
  outlineThinking: "medium",
  outlineVisible: true,
  outlineWidth: 300,
  readingColors: "",
  readingStyle: "enhanced",
  readingSize: 17,
  readingLeading: 175,
  readingSpacing: 14,
  readingWidth: 760,
  outlineSide: "left",
  outlineX: 24,
  outlineY: 24,
  cliClaudeEnabled: false,
  cliCodexEnabled: false,
  cliAgyEnabled: false,
  cliClaudePath: "",
  cliCodexPath: "",
  cliAgyPath: "",
  cliClaudeModels: "sonnet, opus, haiku",
  cliCodexModels: "gpt-5.4, gpt-5.4-mini, gpt-5.3-codex",
  cliAgyModels: "",
  deepseekCatalog: "",
  cliAgyCatalog: "",
  cliIsolateConfig: true,
  cliAgyMode: "auto",
  cliWorkspaceRoot: "",
};

/** 分组复位仅返回界面选项，不触碰凭证、模型分配和历史记录。 */
export function readingDefaults() {
  const {
    readingStyle,
    readingSize,
    readingLeading,
    readingSpacing,
    readingWidth,
    outlineSide,
    outlineX,
    outlineY,
    outlineWidth,
    outlineVisible,
    annotationTag,
    annotationColor,
    readingColors,
  } = DEFAULTS;
  return {
    layout: { readingStyle, readingSize, readingLeading, readingSpacing, readingWidth },
    outline: { outlineSide, outlineX, outlineY, outlineWidth, outlineVisible },
    annotations: { annotationTag, annotationColor, readingColors },
    actions: { quickActions: DEFAULT_QUICK_ACTIONS },
  };
}

export function getPref<T = any>(key: string): T {
  return Zotero.Prefs.get(PREFIX + key, true) as T;
}

export function setPref(key: string, value: any): void {
  Zotero.Prefs.set(PREFIX + key, value, true);
}

export function getSettings(): Settings {
  const out: any = {};
  for (const [k, def] of Object.entries(DEFAULTS)) {
    const v = getPref(k);
    out[k] = v === undefined || v === null ? def : v;
  }
  out.maxReadChars = Math.max(1000, Math.min(50000, Number(out.maxReadChars) || 8000));
  out.quickActions = parseQuickActions(getPref("quickActions"));
  return out as Settings;
}

function parseQuickActions(raw: string | undefined): QuickAction[] {
  if (!raw) return DEFAULT_QUICK_ACTIONS;
  try {
    const list = JSON.parse(raw);
    return normalizeQuickActions(list);
  } catch {
    // fall through
  }
  return DEFAULT_QUICK_ACTIONS;
}

export function saveSettings(patch: Partial<Settings>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (k === "quickActions") {
      setPref(k, JSON.stringify(v));
    } else if (k in DEFAULTS) {
      setPref(k, v as any);
    }
  }
}
