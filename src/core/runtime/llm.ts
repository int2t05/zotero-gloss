import {
  createModels,
  type Model,
  type Api,
  type Context,
  type AssistantMessage,
  type TextContent,
  type ThinkingLevel,
  type ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { getSettings, saveSettings } from "../platform/config";
import { globalEvents } from "../platform/events";
import { cliComplete } from "./agents/runner";
import {
  CLI_PRESET_MODELS,
  CLI_PROVIDERS,
  EFFORT_ORDER,
  cliModelEfforts,
  cliModelEntries,
  parseAgyCatalogJson,
  parseCliModelId,
} from "./agents/providers";

const models = createModels();
models.setProvider(deepseekProvider());

export interface ModelInfo {
  id: string;
  name: string;
  reasoning: boolean;
  thinkingLevels: string[];
  builtin: boolean;
  /** "deepseek" (pi, API key) or a CLI provider id. */
  source: string;
  /** Display group, e.g. "DeepSeek API", "Claude Code". */
  group: string;
  images: boolean;
}

const API_SOURCE = "deepseek";

function errorMessage(err: unknown): string {
  if (err !== null && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}

function toApiThinkingLevel(level: string): ThinkingLevel | undefined {
  return (EFFORT_ORDER as readonly string[]).includes(level) ? (level as ThinkingLevel) : undefined;
}

/** DeepSeek models known to pi, user-configured extra model ids, then the enabled CLI agents. */
export function listModels(override?: Partial<ReturnType<typeof getSettings>>): ModelInfo[] {
  const s = { ...getSettings(), ...(override || {}) };
  const builtin = models.getModels("deepseek");
  const api = { source: API_SOURCE, group: "DeepSeek API" };
  const out: ModelInfo[] = builtin.map((m) => ({
    id: m.id,
    name: m.name,
    reasoning: !!m.reasoning,
    thinkingLevels: thinkingLevelsOf(m),
    builtin: true,
    images: (m.input || []).includes("image"),
    ...api,
  }));
  for (const id of extraModelIds(s.extraModels)) {
    if (!out.some((m) => m.id === id)) {
      out.push({
        id,
        name: id,
        reasoning: true,
        thinkingLevels: ["off", "low", "high", "max"],
        builtin: false,
        images: false,
        ...api,
      });
    }
  }
  const agyCatalog = parseAgyCatalogJson(s.cliAgyCatalog);
  const cli = cliModelEntries(
    { "claude-code": s.cliClaudeEnabled, codex: s.cliCodexEnabled, agy: s.cliAgyEnabled },
    { "claude-code": s.cliClaudeModels, codex: s.cliCodexModels, agy: s.cliAgyModels },
    agyCatalog,
  );
  for (const e of cli) {
    out.push({
      id: e.id,
      name: e.name,
      reasoning: e.efforts.length > 0,
      thinkingLevels: e.efforts,
      builtin: true,
      images: CLI_PROVIDERS[e.provider].supportsImages,
      source: e.provider,
      group: CLI_PROVIDERS[e.provider].label,
    });
  }
  return out;
}

export function isCliModel(id?: string | null): boolean {
  return !!parseCliModelId(id);
}

/** A pi Model stand-in for a CLI agent (the CLI picks the real model). */
function cliModel(id: string): Model<Api> {
  const parsed = parseCliModelId(id);
  if (!parsed) throw new Error(`无效的 CLI 模型 ID: ${id}`);
  const { provider, model } = parsed;
  const def = CLI_PROVIDERS[provider];
  const agyCatalog = provider === "agy" ? parseAgyCatalogJson(getSettings().cliAgyCatalog) : [];
  const efforts = cliModelEfforts(provider, model, agyCatalog);
  const known = (provider === "agy" ? agyCatalog : CLI_PRESET_MODELS[provider]).find(
    (c) => c.id === model,
  );
  const thinkingLevelMap: ThinkingLevelMap = {};
  for (const l of EFFORT_ORDER) thinkingLevelMap[l] = efforts.includes(l) ? l : null;
  return {
    id,
    name: model ? `${def.label} · ${known?.label || model}` : `${def.label}（默认模型）`,
    api: "cli",
    provider,
    baseUrl: "",
    reasoning: efforts.length > 0,
    thinkingLevelMap,
    input: def.supportsImages ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 32000,
  };
}

function extraModelIds(raw = getSettings().extraModels): string[] {
  return String(raw || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function thinkingLevelsOf(m: Model<Api>): string[] {
  if (!m.reasoning) return ["off"];
  const map: ThinkingLevelMap = m.thinkingLevelMap ?? {};
  const levels = ["off"];
  for (const l of EFFORT_ORDER) {
    if (map[l] !== null && (map[l] !== undefined || l in map)) levels.push(l);
  }
  return levels.length > 1 ? levels : ["off", "high"];
}

/** Resolve a model id to a pi Model, applying the configured base URL. */
export function getModel(id?: string): Model<Api> {
  const settings = getSettings();
  const wanted = id || settings.model;
  if (isCliModel(wanted)) return cliModel(wanted);
  let model = models.getModel("deepseek", wanted);
  if (!model) {
    // Unknown DeepSeek id (e.g. a newer model): reuse the flash definition.
    const base = models.getModel("deepseek", "deepseek-flash") || models.getModels("deepseek")[0];
    if (!base) throw new Error("未找到可用的 DeepSeek 模型定义");
    model = { ...base, id: wanted, name: wanted };
  }
  const baseUrl = settings.baseUrl.trim().replace(/\/+$/, "");
  if (baseUrl && baseUrl !== model.baseUrl) model = { ...model, baseUrl };
  return model;
}

function nearestThinkingLevel(
  levels: string[],
  level: string,
  preferLower: boolean,
): string | undefined {
  const idx = EFFORT_ORDER.indexOf(level as (typeof EFFORT_ORDER)[number]);
  if (idx === -1) return undefined;
  if (preferLower) {
    for (let j = idx - 1; j >= 0; j--) {
      const e = EFFORT_ORDER[j];
      if (e && levels.includes(e)) return e;
    }
    for (let j = idx + 1; j < EFFORT_ORDER.length; j++) {
      const e = EFFORT_ORDER[j];
      if (e && levels.includes(e)) return e;
    }
    return undefined;
  }
  for (let d = 1; d < EFFORT_ORDER.length; d++) {
    for (const j of [idx + d, idx - d]) {
      const e = EFFORT_ORDER[j];
      if (e && levels.includes(e)) return e;
    }
  }
  return undefined;
}

export function clampThinking(model: Model<Api>, level: string): string {
  const levels = thinkingLevelsOf(model);
  // Fixed-effort CLI models have no adjustable thinking level
  if (isCliModel(model.id) && !model.reasoning) return "off";
  // Configurable CLI agents always think; "off" means their lowest effort
  if (isCliModel(model.id) && (level === "off" || !level))
    return levels.find((l) => l !== "off") || "low";
  if (levels.includes(level)) return level;
  if (level === "off") return "off";
  // pick the closest supported level
  return nearestThinkingLevel(levels, level, false) ?? levels[levels.length - 1] ?? "off";
}

function requireApiKey(): string {
  const key = getSettings().apiKey.trim();
  if (!key)
    throw new Error(
      "尚未配置 DeepSeek API Key，请在 Gloss 设置中填写，或改用 Claude Code / Codex / Antigravity。",
    );
  return key;
}

interface TextCallOpts {
  model?: string;
  reasoning?: string;
  signal?: AbortSignal;
  maxTokens?: number;
}

function prepareCall(context: Context, opts: TextCallOpts) {
  const model = getModel(opts.model || getSettings().quickModel);
  const reasoning =
    opts.reasoning && opts.reasoning !== "off" ? clampThinking(model, opts.reasoning) : undefined;
  if (isCliModel(model.id)) {
    return {
      kind: "cli" as const,
      modelId: model.id,
      input: {
        ...contextToPrompt(context),
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    };
  }
  const apiReasoning = reasoning !== undefined ? toApiThinkingLevel(reasoning) : undefined;
  return {
    kind: "api" as const,
    model,
    options: {
      apiKey: requireApiKey(),
      ...(apiReasoning !== undefined ? { reasoning: apiReasoning } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    },
  };
}

/** streamFn for pi Agent instances: injects the API key on every request. */
export const streamFn: StreamFn = (model, context, options) =>
  models.streamSimple(model, context, { ...options, apiKey: requireApiKey() });

export async function completeText(context: Context, opts: TextCallOpts = {}): Promise<string> {
  const call = prepareCall(context, opts);
  if (call.kind === "cli") return cliComplete(call.modelId, call.input);
  const msg: AssistantMessage = await models.completeSimple(call.model, context, call.options);
  if (msg.stopReason === "error" || msg.stopReason === "aborted") {
    throw new Error(msg.errorMessage || `请求失败 (${msg.stopReason})`);
  }
  return msg.content
    .filter((c): c is TextContent => c.type === "text")
    .map((c) => c.text)
    .join("");
}

/**
 * Thinking level for a model, falling back to the nearest LOWER supported level (then higher),
 * so e.g. "medium" on DeepSeek Flash (low / high / max only) runs as "low", not "high".
 */
export function pickThinking(model: Model<Api>, level: string): string | undefined {
  if (!level || level === "off") return undefined;
  const levels = thinkingLevelsOf(model);
  if (levels.includes(level)) return level;
  return nearestThinkingLevel(levels, level, true);
}

/** Stream a completion; `onEvent` sees thinking / text progress. Returns the full text. */
export async function streamText(
  context: Context,
  opts: TextCallOpts,
  onEvent: (e: { type: "thinking" | "text"; text: string; thinking: string }) => void,
): Promise<string> {
  const call = prepareCall(context, opts);
  if (call.kind === "cli") return cliComplete(call.modelId, call.input, onEvent);
  const stream = models.streamSimple(call.model, context, call.options);
  let text = "";
  let thinking = "";
  for await (const ev of stream) {
    if (ev.type === "text_delta") {
      text += ev.delta;
      onEvent({ type: "text", text, thinking });
    } else if (ev.type === "thinking_delta") {
      thinking += ev.delta;
      onEvent({ type: "thinking", text, thinking });
    } else if (ev.type === "error") {
      throw new Error(ev.error?.errorMessage || "请求失败");
    }
  }
  if (opts.signal?.aborted) throw new Error("aborted");
  return text;
}

/** Flatten a pi context into one prompt (+ images) for a one-shot CLI call. */
function contextToPrompt(context: Context): {
  systemPrompt?: string;
  prompt: string;
  images: { data: string; mimeType: string }[];
} {
  const images: { data: string; mimeType: string }[] = [];
  const parts: string[] = [];
  const multi = context.messages.length > 1;
  for (const m of context.messages) {
    let text = "";
    if (typeof m.content === "string") text = m.content;
    else
      for (const c of m.content || []) {
        if (c.type === "text") text += (text ? "\n" : "") + c.text;
        else if (c.type === "image") images.push({ data: c.data, mimeType: c.mimeType });
      }
    if (!text) continue;
    parts.push(multi ? `${m.role === "assistant" ? "Assistant" : "User"}: ${text}` : text);
  }
  return {
    ...(context.systemPrompt !== undefined ? { systemPrompt: context.systemPrompt } : {}),
    prompt: parts.join("\n\n"),
    images,
  };
}

/** Round-trip a tiny prompt through any model (API or CLI). */
export async function testModel(id: string): Promise<{ ok: boolean; message: string }> {
  const t0 = Date.now();
  try {
    const text = await completeText(
      { messages: [{ role: "user", content: "Reply with exactly: OK", timestamp: Date.now() }] },
      { model: id, maxTokens: 20 },
    );
    return {
      ok: true,
      message: `${getModel(id).name} 回复：${text.trim().slice(0, 50)}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`,
    };
  } catch (e: unknown) {
    return { ok: false, message: errorMessage(e) };
  }
}

/** Fetch remote model IDs from the configured OpenAI-compatible / DeepSeek endpoint and cache them. */
export async function fetchRemoteModels(): Promise<string[]> {
  const settings = getSettings();
  const res = await fetch(settings.baseUrl.replace(/\/+$/, "") + "/models", {
    headers: { Authorization: `Bearer ${requireApiKey()}` },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const data: unknown = await res.json();
  const list =
    typeof data === "object" && data !== null && "data" in data && Array.isArray(data.data)
      ? data.data
      : [];
  const remoteModels: string[] = list
    .map((m: unknown) =>
      typeof m === "object" && m !== null && "id" in m ? String(m.id || "").trim() : "",
    )
    .filter(Boolean);
  saveSettings({ deepseekCatalog: JSON.stringify(remoteModels) });
  globalEvents.emit({ type: "settings-changed" });
  return remoteModels;
}

/** Check credentials and list models available on the account. */
export async function testConnection(): Promise<{
  ok: boolean;
  message: string;
  remoteModels: string[];
}> {
  const settings = getSettings();
  let remoteModels: string[] = [];
  try {
    remoteModels = await fetchRemoteModels();
    const text = await completeText(
      { messages: [{ role: "user", content: "Reply with exactly: OK", timestamp: Date.now() }] },
      { model: settings.model, maxTokens: 20 },
    );
    return { ok: true, message: `连接成功，模型回复：${text.trim().slice(0, 50)}`, remoteModels };
  } catch (e: unknown) {
    return { ok: false, message: errorMessage(e), remoteModels };
  }
}
