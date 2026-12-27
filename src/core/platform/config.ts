import { DEFAULT_API_URL, resolveModelSettings } from "../../shared/api-models";
import {
  DEFAULT_QUICK_ACTIONS,
  normalizeQuickActions,
  type QuickAction,
} from "../../shared/selection-toolbar";
export { DEFAULT_QUICK_ACTIONS, type QuickAction };
import { AI_ASSIST_TAG } from "../../shared/reading-colors";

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
  inputPrediction: boolean;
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
  /** Model for outline analysis ("" = quick model). */
  outlineModel: string;
  /** Thinking level for outline analysis (falls back to the next lower level the model supports). */
  outlineThinking: string;
  /** Outline navigator expanded (false = collapsed to the edge tab). */
  outlineVisible: boolean;
  /** Outline column width in px (the PDF view shrinks by this much). */
  outlineWidth: number;
  readingColors: string;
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
  localToolRoots: string;
  writeTools: string;
  turbo: boolean;
  localToolsEnabled: boolean;
  /** Workspace root for CLI agents ("" = <Zotero data dir>/gloss). */
  cliWorkspaceRoot: string;
}

const DEFAULTS: Omit<Settings, "quickActions"> = {
  minerEnabled: false,
  minerAuto: false,
  minerBaseUrl: "",
  minerKey: "",
  apiKey: "",
  baseUrl: DEFAULT_API_URL,
  model: "deepseek-flash",
  thinkingLevel: "high",
  quickModel: "deepseek-flash",
  extraModels: "",
  targetLanguage: "简体中文",
  inputPrediction: true,
  replyLanguage: "简体中文",
  customSystemPrompt: "",
  maxReadChars: 8000,
  searchEngine: "duckduckgo",
  fetchEngine: "local",
  tavilyKey: "",
  braveKey: "",
  searxngUrl: "",
  annotationColor: "#a28ae5",
  annotationTag: AI_ASSIST_TAG,
  outlineModel: "",
  outlineThinking: "medium",
  outlineVisible: true,
  outlineWidth: 300,
  readingColors: "",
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
  localToolRoots: "",
  writeTools: "",
  turbo: false,
  localToolsEnabled: false,
  cliWorkspaceRoot: "",
};

/** 分组复位仅返回界面选项，不触碰凭证、模型分配和历史记录。 */
export function readingDefaults() {
  const { outlineWidth, outlineVisible, annotationTag, annotationColor, readingColors } = DEFAULTS;
  return {
    outline: { outlineWidth, outlineVisible },
    annotations: { annotationTag, annotationColor, readingColors },
    actions: { quickActions: DEFAULT_QUICK_ACTIONS },
  };
}

export type PrefValue = string | number | boolean;

function isPrefValue(v: unknown): v is PrefValue {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

export function getPref<T = unknown>(key: string): T {
  return Zotero.Prefs.get(PREFIX + key, true) as T;
}

export function setPref(key: string, value: PrefValue): void {
  Zotero.Prefs.set(PREFIX + key, value, true);
}

export function getSettings(mode: "draft" | "runtime" = "runtime"): Settings {
  const out: Record<keyof Omit<Settings, "quickActions">, PrefValue> = { ...DEFAULTS };
  for (const [k, def] of Object.entries(DEFAULTS) as Array<
    [keyof Omit<Settings, "quickActions">, PrefValue]
  >) {
    const v = getPref(k);
    out[k] = v === undefined || v === null || !isPrefValue(v) ? def : v;
  }
  out.maxReadChars = Math.max(1000, Math.min(50000, Number(out.maxReadChars) || 8000));
  const settings = {
    ...(out as Omit<Settings, "quickActions">),
    quickActions: parseQuickActions(getPref<string | undefined>("quickActions")),
  };
  return mode === "draft" ? settings : resolveModelSettings(settings);
}

function parseQuickActions(raw: unknown): QuickAction[] {
  if (typeof raw !== "string" || !raw) return DEFAULT_QUICK_ACTIONS;
  try {
    const list = normalizeQuickActions(JSON.parse(raw));
    return !getPref("quickActionsEdited") && isStaleDefault(list) ? DEFAULT_QUICK_ACTIONS : list;
  } catch {
    // fall through
  }
  return DEFAULT_QUICK_ACTIONS;
}

/** v0.5.0 的默认操作，可能已随其他设置落盘；须与存量数据逐字一致，不随 DEFAULT_QUICK_ACTIONS 调整。 */
const STALE_DEFAULT_ACTIONS: QuickAction[] = [
  {
    id: "explain",
    label: "解释",
    mode: "agent",
    prompt:
      "请结合论文上下文解释下面这段内容（必要时查阅论文其他部分），说明其含义、作用以及涉及的关键概念：\n\n{text}",
  },
  { id: "translate", label: "翻译", mode: "translate", prompt: "" },
  {
    id: "summarize",
    label: "总结",
    mode: "agent",
    prompt: "请用简洁的要点总结下面这段内容的核心意思：\n\n{text}",
  },
];

/** 用户也可能主动排成相同内容，调用方须结合 quickActionsEdited 判断。 */
function isStaleDefault(list: QuickAction[]): boolean {
  return JSON.stringify(list) === JSON.stringify(normalizeQuickActions(STALE_DEFAULT_ACTIONS));
}

export function saveSettings(patch: Partial<Settings>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (k === "quickActions") {
      setPref(k, JSON.stringify(v));
      setPref("quickActionsEdited", true);
    } else if (k in DEFAULTS && isPrefValue(v)) {
      setPref(k, v);
    }
  }
}

export interface WebMcpConfig {
  enabled: boolean;
  url: string;
  headerName: string;
  headerValue: string;
}

export function validateWebMcpConfig(config: WebMcpConfig): string | null {
  const { enabled, url, headerName, headerValue } = config;
  if (
    typeof enabled !== "boolean" ||
    typeof url !== "string" ||
    typeof headerName !== "string" ||
    typeof headerValue !== "string"
  )
    return "联网增强配置无效";
  if (!enabled && !url && !headerName && !headerValue) return null;
  try {
    const endpoint = new URL(url);
    if (
      endpoint.protocol !== "https:" &&
      !(
        endpoint.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
      )
    )
      return "请使用 HTTPS 或本机回环 HTTP 地址";
    if (
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      url.includes("#") ||
      /\s/.test(url)
    )
      return "地址不能包含凭据、查询参数、空白或片段";
  } catch {
    return "请输入有效的 MCP 地址";
  }
  if (!headerName && !headerValue) return null;
  if (!/^(Authorization|X-[a-z0-9-]*(Key|Token|Auth))$/i.test(headerName))
    return "认证头请使用 Authorization 或以 Key、Token、Auth 结尾的 X- 字段";
  if (!/^[ -~]+$/.test(headerValue) || !headerValue.trim()) return "请输入有效的认证值";
  return null;
}

// 单独存储，避免通用设置快照携带联网凭据。
export function getWebMcpConfig(): WebMcpConfig {
  const raw = getPref<string>("webMcp");
  if (raw) {
    try {
      const config: WebMcpConfig = JSON.parse(raw);
      if (!validateWebMcpConfig(config)) return config;
    } catch {
      // 无效配置保持关闭。
    }
  }
  return { enabled: false, url: "", headerName: "", headerValue: "" };
}

export function saveWebMcpConfig(config: WebMcpConfig): void {
  const error = validateWebMcpConfig(config);
  if (error) throw new Error(error);
  setPref("webMcp", config.url ? JSON.stringify(config) : "");
}

export function getWebMcpDraft(): WebMcpConfig {
  const { enabled, url, headerName } = getWebMcpConfig();
  return { enabled, url, headerName, headerValue: "" };
}

export function applyWebMcpDraft({ enabled, url, headerName, headerValue }: WebMcpConfig): void {
  const saved = getWebMcpConfig();
  const resolvedValue =
    headerValue === "" && url === saved.url && headerName === saved.headerName
      ? saved.headerValue
      : headerValue;
  saveWebMcpConfig({ enabled, url, headerName, headerValue: resolvedValue });
}
