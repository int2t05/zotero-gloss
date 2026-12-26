/**
 * CLI agent providers: model ids, thinking levels and the exact command lines.
 * Pure module (unit tested); spawning lives in proc.ts / runner.ts.
 *
 * Model ids: "<provider>" uses the CLI's own default model, "<provider>:<model>"
 * passes --model. Providers: claude-code (Claude Code), codex (OpenAI Codex
 * CLI), agy (Google Antigravity CLI).
 */
import { MCP_SERVER_NAME } from "../mcp/protocol.ts";
import { agyParser, claudeParser, codexParser, type CliParser } from "./parsers.ts";

export type CliProviderId = "claude-code" | "codex" | "agy";

export interface CliProviderDef {
  id: CliProviderId;
  label: string;
  /** Executable name looked up on PATH. */
  bin: string;
  /** Thinking levels offered in the UI (mapped to the CLI's effort flag). */
  thinkingLevels: string[];
  /** Tool results with images reach the model (else images are described by a vision model). */
  supportsImages: boolean;
  /** True when instructions are read from workspace AGENTS.md rather than inlined. */
  instructionsInWorkspace: boolean;
  /** True when new sessions accept a caller-supplied session id. */
  supportsNewSessionId: boolean;
  /** True when user images are sent inline via stream-json stdin rather than saved as files. */
  inlineImages: boolean;
  /** True when CLI flags disable tools natively (else one-shot calls need a prompt guard). */
  hasNativeNoToolsFlag: boolean;
  /** True when one-shot image requests need the CLI's permission/mode flag. */
  autoModeOnOneShotImage: boolean;
  /** Settings key storing an explicit executable path override. */
  pathPref: "cliClaudePath" | "cliCodexPath" | "cliAgyPath";
  parser(): CliParser;
  install: string;
}

export const CLI_PROVIDERS: Record<CliProviderId, CliProviderDef> = {
  "claude-code": {
    id: "claude-code",
    label: "Claude Code",
    bin: "claude",
    thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
    supportsImages: true,
    instructionsInWorkspace: false,
    supportsNewSessionId: true,
    inlineImages: true,
    hasNativeNoToolsFlag: true,
    autoModeOnOneShotImage: false,
    pathPref: "cliClaudePath",
    parser: claudeParser,
    install:
      "npm i -g @anthropic-ai/claude-code（或 brew install claude-code），然后运行一次 claude 登录",
  },
  codex: {
    id: "codex",
    label: "Codex",
    bin: "codex",
    thinkingLevels: ["low", "medium", "high", "xhigh"],
    supportsImages: true,
    instructionsInWorkspace: true,
    supportsNewSessionId: false,
    inlineImages: false,
    hasNativeNoToolsFlag: false,
    autoModeOnOneShotImage: false,
    pathPref: "cliCodexPath",
    parser: codexParser,
    install: "npm i -g @openai/codex（或 brew install codex），然后运行 codex login",
  },
  agy: {
    id: "agy",
    label: "Antigravity",
    bin: "agy",
    thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
    supportsImages: true,
    instructionsInWorkspace: false,
    supportsNewSessionId: false,
    inlineImages: false,
    hasNativeNoToolsFlag: false,
    autoModeOnOneShotImage: true,
    pathPref: "cliAgyPath",
    parser: agyParser,
    install: "安装 Antigravity CLI（agy）并登录，然后在本页安装 Zotero 工具插件",
  },
};

export const CLI_PROVIDER_IDS = Object.keys(CLI_PROVIDERS) as CliProviderId[];

export const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const BAKED_EFFORT_RE = /^(.+)-(minimal|low|medium|high|xhigh|max)$/i;

/** 模型名本身已固化思考档位（或为 orchestrator）时禁止再传 `--effort`。 */
export function isFixedEffortModel(modelName: string): boolean {
  return BAKED_EFFORT_RE.test(modelName) || /orchestrator/i.test(modelName);
}

export interface DiscoveredCliModel {
  /** Model id passed to CLI --model (without "<provider>:" prefix). */
  id: string;
  /** Human-readable model name. */
  label: string;
  /** Supported --effort values; empty = fixed effort (do not pass --effort). */
  efforts: string[];
}

export const CLI_PRESET_MODELS: Record<CliProviderId, DiscoveredCliModel[]> = {
  "claude-code": [
    { id: "sonnet", label: "Claude Sonnet", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "opus", label: "Claude Opus", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "haiku", label: "Claude Haiku", efforts: ["low", "medium", "high"] },
    {
      id: "claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
      efforts: ["low", "medium", "high", "xhigh", "max"],
    },
    {
      id: "claude-opus-4-6",
      label: "Claude Opus 4.6",
      efforts: ["low", "medium", "high", "xhigh", "max"],
    },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", efforts: ["low", "medium", "high"] },
  ],
  codex: [
    { id: "gpt-5.4", label: "GPT-5.4", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gpt-5.4-mini", label: "GPT-5.4 Mini", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gpt-5.3-codex", label: "GPT-5.3 Codex", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gpt-5.2-codex", label: "GPT-5.2 Codex", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "o3", label: "o3", efforts: ["low", "medium", "high"] },
    { id: "o4-mini", label: "o4-mini", efforts: ["low", "medium", "high"] },
  ],
  agy: [],
};

/**
 * Parse `agy models` stdout (`<id>\t<Display Name>` lines). Multi-effort families
 * (e.g. `gemini-4-carbon-{low,medium,high}`) are grouped into one family entry with
 * its exact `efforts` list; single/fixed models (e.g. Orchestrator, single-tier OSS)
 * keep their exact id with `efforts: []` so `--effort` is never sent for them.
 */
export function parseAgyModelsOutput(raw: string): DiscoveredCliModel[] {
  interface Group {
    kind: "family" | "fixed";
    baseId: string;
    baseLabel: string;
    variants: { rawId: string; rawLabel: string; effort: string }[];
  }
  const order: Group[] = [];
  const byBase = new Map<string, Group>();

  for (const line of String(raw || "").split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\t+(.+)$/);
    if (!m) continue;
    const rawId = m[1];
    const rawLabel = m[2];
    if (!rawId || !rawLabel) continue;
    const suffix = rawId.match(BAKED_EFFORT_RE);
    const suffixBase = suffix?.[1];
    const suffixEffort = suffix?.[2];
    if (suffixBase && suffixEffort && !/orchestrator/i.test(rawId)) {
      const baseId = suffixBase;
      const effort = suffixEffort.toLowerCase();
      const baseLabel =
        rawLabel.replace(/\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i, "").trim() || baseId;
      let g = byBase.get(baseId);
      if (!g) {
        g = { kind: "family", baseId, baseLabel, variants: [] };
        byBase.set(baseId, g);
        order.push(g);
      }
      if (!g.variants.some((v) => v.effort === effort))
        g.variants.push({ rawId, rawLabel: rawLabel.trim(), effort });
    } else {
      order.push({ kind: "fixed", baseId: rawId, baseLabel: rawLabel.trim(), variants: [] });
    }
  }

  return order.map((g) => {
    if (g.kind === "fixed") return { id: g.baseId, label: g.baseLabel, efforts: [] };
    if (g.variants.length === 1) {
      const only = g.variants[0];
      if (only) return { id: only.rawId, label: only.rawLabel, efforts: [] };
    }
    const efforts = EFFORT_ORDER.filter((e) => g.variants.some((v) => v.effort === e));
    return { id: g.baseId, label: g.baseLabel, efforts: [...efforts] };
  });
}

const EFFORT_SET = new Set<string>(EFFORT_ORDER);

export function parseAgyCatalogJson(raw?: string | null): DiscoveredCliModel[] {
  if (!raw) return [];
  try {
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (x): x is Record<string, unknown> & { id: string } =>
          typeof x === "object" &&
          x !== null &&
          "id" in x &&
          typeof x.id === "string" &&
          !!x.id.trim(),
      )
      .map((x) => ({
        id: x.id.trim(),
        label: String(x["label"] || x.id).trim(),
        efforts: Array.isArray(x["efforts"])
          ? x["efforts"].filter((e): e is string => typeof e === "string" && EFFORT_SET.has(e))
          : [],
      }));
  } catch {
    return [];
  }
}

/** Supported --effort levels for a specific CLI model; empty = fixed effort (never pass --effort). */
export function cliModelEfforts(
  provider: CliProviderId,
  modelName: string,
  agyCatalog: DiscoveredCliModel[] = [],
): string[] {
  const m = (modelName || "").trim();
  if (!m) return CLI_PROVIDERS[provider].thinkingLevels;
  if (provider === "agy") {
    const found = agyCatalog.find((c) => c.id === m);
    if (found) return found.efforts;
    if (isFixedEffortModel(m)) return [];
    return CLI_PROVIDERS.agy.thinkingLevels;
  }
  const preset = CLI_PRESET_MODELS[provider].find((c) => c.id === m);
  return preset ? preset.efforts : CLI_PROVIDERS[provider].thinkingLevels;
}

export function parseCliModelId(
  id: string | undefined | null,
): { provider: CliProviderId; model: string } | null {
  if (!id) return null;
  const i = id.indexOf(":");
  const provider = (i < 0 ? id : id.slice(0, i)) as CliProviderId;
  if (!CLI_PROVIDERS[provider]) return null;
  return { provider, model: i < 0 ? "" : id.slice(i + 1).trim() };
}

/** Map a pi thinking level to the provider/model's effort value (undefined = omit --effort). */
export function mapEffort(
  provider: CliProviderId,
  level?: string,
  modelName = "",
  agyCatalog: DiscoveredCliModel[] = [],
): string | undefined {
  if (!level) return undefined;
  const levels = cliModelEfforts(provider, modelName, agyCatalog);
  if (!levels.length) return undefined;
  if (level === "off" || level === "minimal") return levels[0];
  if (levels.includes(level)) return level;
  const idx = (EFFORT_ORDER as readonly string[]).indexOf(level);
  if (idx !== -1) {
    for (let j = idx - 1; j >= 0; j--) {
      const e = EFFORT_ORDER[j];
      if (e && levels.includes(e)) return e;
    }
    for (let j = idx + 1; j < EFFORT_ORDER.length; j++) {
      const e = EFFORT_ORDER[j];
      if (e && levels.includes(e)) return e;
    }
  }
  return levels[levels.length - 1];
}

export interface CliModelEntry {
  id: string;
  name: string;
  provider: CliProviderId;
  model: string;
  efforts: string[];
}

/** Models offered for the enabled providers (discovered agy catalog + user-configured models). */
export function cliModelEntries(
  enabled: Partial<Record<CliProviderId, boolean>>,
  extra: Partial<Record<CliProviderId, string>>,
  agyCatalog: DiscoveredCliModel[] = [],
): CliModelEntry[] {
  const out: CliModelEntry[] = [];
  for (const p of CLI_PROVIDER_IDS) {
    if (!enabled[p]) continue;
    const def = CLI_PROVIDERS[p];
    out.push({
      id: p,
      name: `${def.label}（默认模型）`,
      provider: p,
      model: "",
      efforts: def.thinkingLevels,
    });
    if (p === "agy") {
      for (const c of agyCatalog) {
        const fullId = `agy:${c.id}`;
        if (!out.some((e) => e.id === fullId)) {
          out.push({
            id: fullId,
            name: `${def.label} · ${c.label}`,
            provider: "agy",
            model: c.id,
            efforts: c.efforts,
          });
        }
      }
    }
    const presets = CLI_PRESET_MODELS[p];
    for (const m of String(extra[p] || "")
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      const fullId = `${p}:${m}`;
      if (out.some((e) => e.id === fullId)) continue;
      const known = (p === "agy" ? agyCatalog : presets).find((c) => c.id === m);
      const label = known ? known.label : m;
      const efforts = cliModelEfforts(p, m, agyCatalog);
      out.push({ id: fullId, name: `${def.label} · ${label}`, provider: p, model: m, efforts });
    }
  }
  return out;
}

export interface CliTurnSpec {
  prompt: string;
  /** Appended to the CLI's system prompt where supported (Claude Code); otherwise inlined into fresh sessions. */
  systemPrompt?: string;
  /** Instructions are already in the workspace's AGENTS.md (Codex reads it). */
  instructionsInWorkspace?: boolean;
  model?: string;
  effort?: string;
  /** MCP bridge URL; omitted = no tools (one-shot text tasks). */
  mcpUrl?: string;
  /** Continue this CLI session / thread / conversation. */
  resumeId?: string;
  /** Claude Code: id for a new session. */
  newSessionId?: string;
  /** Inline images (Claude Code stream-json input). */
  images?: { data: string; mimeType: string }[];
  /** Image files in the workspace (Codex -i; mentioned in the prompt for agy). */
  imagePaths?: string[];
  /** Skip the CLIs' own user settings / MCP servers. */
  isolate?: boolean;
  /** agy --mode. */
  agyMode?: string;
  /** Don't persist the CLI session (one-shot tasks). */
  ephemeral?: boolean;
}

export interface CliInvocation {
  args: string[];
  /** Written to stdin, then stdin is closed. */
  stdin: string;
}

function inlineInstructions(
  spec: Pick<CliTurnSpec, "prompt" | "systemPrompt" | "resumeId" | "instructionsInWorkspace">,
): string {
  if (!spec.systemPrompt || spec.resumeId || spec.instructionsInWorkspace) return spec.prompt;
  return `<instructions>\n${spec.systemPrompt.trim()}\n</instructions>\n\n${spec.prompt}`;
}

export function buildAgyStreamArgs(
  spec: Pick<CliTurnSpec, "resumeId" | "agyMode" | "model" | "effort" | "ephemeral">,
): string[] {
  const args = ["--input-format", "stream-json", "--output-format", "stream-json"];
  if (spec.ephemeral) args.push("--disable-slash-commands");
  if (spec.resumeId) args.push("--conversation", spec.resumeId);
  if (spec.agyMode === "auto") args.push("--dangerously-skip-permissions");
  else if (spec.agyMode) args.push("--mode", spec.agyMode);
  if (spec.model) args.push("--model", spec.model);
  const allowEffort = !spec.model || !isFixedEffortModel(spec.model);
  if (spec.effort && allowEffort) args.push("--effort", spec.effort);
  return args;
}

export function formatAgyStreamTurn(
  spec: Pick<
    CliTurnSpec,
    "prompt" | "systemPrompt" | "resumeId" | "instructionsInWorkspace" | "imagePaths"
  >,
): string {
  let prompt = inlineInstructions(spec);
  if (spec.imagePaths?.length)
    prompt += `\n\n(Attached image files: ${spec.imagePaths.join(", ")})`;
  return JSON.stringify({ event: "user", message: { content: prompt } }) + "\n";
}

export function buildInvocation(provider: CliProviderId, spec: CliTurnSpec): CliInvocation {
  switch (provider) {
    case "claude-code": {
      const args = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--strict-mcp-config",
        "--tools",
        "",
      ];
      if (spec.mcpUrl) {
        args.push(
          "--mcp-config",
          JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { type: "http", url: spec.mcpUrl } } }),
          "--allowedTools",
          `mcp__${MCP_SERVER_NAME}`,
          "--permission-mode",
          "dontAsk",
        );
      }
      if (spec.systemPrompt) args.push("--append-system-prompt", spec.systemPrompt);
      if (spec.isolate) args.push("--setting-sources", "");
      if (spec.model) args.push("--model", spec.model);
      if (spec.effort) args.push("--effort", spec.effort);
      if (spec.ephemeral) args.push("--no-session-persistence");
      else if (spec.resumeId) args.push("--resume", spec.resumeId);
      else if (spec.newSessionId) args.push("--session-id", spec.newSessionId);
      type ClaudeInputBlock =
        | { type: "text"; text: string }
        | { type: "image"; source: { type: "base64"; media_type: string; data: string } };
      const content: ClaudeInputBlock[] = [{ type: "text", text: spec.prompt }];
      for (const img of spec.images || [])
        content.push({
          type: "image",
          source: { type: "base64", media_type: img.mimeType, data: img.data },
        });
      const msg = { type: "user", message: { role: "user", content } };
      return { args, stdin: JSON.stringify(msg) + "\n" };
    }
    case "codex": {
      const args = ["exec"];
      if (spec.resumeId) args.push("resume");
      // -i takes several values: keep it before the other flags and the "-" prompt marker
      for (const p of spec.imagePaths || []) args.push("-i", p);
      args.push("--json", "--skip-git-repo-check", "-c", 'sandbox_mode="read-only"');
      if (spec.mcpUrl) {
        args.push(
          "-c",
          `mcp_servers.${MCP_SERVER_NAME}.url=${JSON.stringify(spec.mcpUrl)}`,
          "-c",
          `mcp_servers.${MCP_SERVER_NAME}.default_tools_approval_mode="approve"`,
        );
      }
      if (spec.isolate) args.push("--ignore-user-config");
      if (spec.model) args.push("-m", spec.model);
      if (spec.effort) args.push("-c", `model_reasoning_effort=${JSON.stringify(spec.effort)}`);
      if (spec.ephemeral) args.push("--ephemeral");
      if (spec.resumeId) args.push(spec.resumeId);
      args.push("-");
      return { args, stdin: inlineInstructions(spec) };
    }
    case "agy": {
      return { args: buildAgyStreamArgs(spec), stdin: formatAgyStreamTurn(spec) };
    }
  }
}
