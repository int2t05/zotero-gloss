/**
 * Run one CLI agent turn: resolve the executable, spawn it with the command line
 * from providers.ts, parse its JSONL stream and report normalized events.
 * Also provides one-shot text completion (translation, session titles, outline,
 * image description) through a CLI.
 */
import { getSettings } from "../../platform/config";
import { agyToken, mcpUrl, openRun, setAgyRun, type BridgeRun } from "../mcp/bridge";
import { LineSplitter, type CliEvent } from "./parsers";
import {
  buildAgyStreamArgs,
  buildInvocation,
  CLI_PROVIDERS,
  formatAgyStreamTurn,
  mapEffort,
  parseAgyCatalogJson,
  parseCliModelId,
  type CliProviderId,
  type CliTurnSpec,
} from "./providers";
import {
  resolveExecutable,
  runCapture,
  spawn,
  spawnInteractive,
  type InteractiveProcess,
} from "./proc";
import { AGY_PLUGIN_NAME, saveAttachment, workspaceRoot } from "./workspace";

const AGY_EFFORT_CONFLICT_RE =
  /invalid model selection|--effort\b.*(?:not supported|conflicts with)/i;
const ABORTED_ERROR = "已停止";
const AGY_PLUGIN_MISSING_ERROR =
  "Antigravity 还没有安装 Zotero 工具插件：请在 Gloss 设置 →「模型来源」中点「安装插件」。";

export interface AgyPluginStatus {
  installed: boolean;
  enabled: boolean;
  message: string;
}

export interface CliRunOptions {
  cwd: string;
  signal?: AbortSignal;
  /** 提供时自动完成对应 CLI 的 MCP bridge 绑定、插件就绪检查与释放。 */
  bridge?: BridgeRun;
  onEvent?: (e: CliEvent) => void;
}

export interface CliRunResult {
  ok: boolean;
  aborted: boolean;
  sessionId?: string;
  error?: string;
  text: string;
}

function stderrTail(stderr: string): string {
  return stderr.trim().split("\n").slice(-6).join("\n");
}

function formatExitError(provider: CliProviderId, code: number, tail: string): string {
  return `${CLI_PROVIDERS[provider].label} 退出（代码 ${code}）${tail ? `：${tail}` : ""}`;
}

function shouldRetryWithoutEffort(
  provider: CliProviderId,
  spec: CliTurnSpec,
  aborted: boolean,
  detail: string,
): boolean {
  return provider === "agy" && !!spec.effort && !aborted && AGY_EFFORT_CONFLICT_RE.test(detail);
}

let agyPluginReady = false;

/** 失效 agy 插件就绪缓存（卸载/重装插件或关闭进程时调用）。 */
export function invalidateAgyPluginReady(): void {
  agyPluginReady = false;
}

interface AgyPluginEntry {
  name?: string;
  enabled?: boolean;
  status?: string;
}

function errorMessage(err: unknown): string {
  if (err !== null && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}

/** 查询当前 agy Zotero 工具插件安装与启用状态。 */
export async function queryAgyPluginStatus(): Promise<AgyPluginStatus> {
  const agy = await executableFor("agy");
  const r = await runCapture(agy, ["plugin", "list", "--json"]);
  let entry: AgyPluginEntry | null = null;
  try {
    const data: unknown = JSON.parse(r.stdout);
    const list: unknown[] = Array.isArray(data)
      ? data
      : data !== null &&
          typeof data === "object" &&
          "plugins" in data &&
          Array.isArray(data.plugins)
        ? data.plugins
        : [];
    const found = list.find(
      (p): p is AgyPluginEntry =>
        typeof p === "object" && p !== null && "name" in p && p.name === AGY_PLUGIN_NAME,
    );
    entry = found ?? null;
  } catch {
    // 兼容不支持 --json 的旧版 agy：回退到文本列表解析
    if (r.stdout.includes(`- ${AGY_PLUGIN_NAME} `))
      entry = { name: AGY_PLUGIN_NAME, enabled: r.stdout.includes(`${AGY_PLUGIN_NAME} (enabled)`) };
  }
  if (!entry) return { installed: false, enabled: false, message: "未安装 Zotero 工具插件" };
  const enabled = entry.enabled !== false && entry.status !== "disabled";
  return { installed: true, enabled, message: enabled ? "已安装并启用" : "已安装，但被禁用" };
}

/** 确保 agy 插件已安装（仅缓存已确认安装的结果，避免状态滞留）。 */
export async function ensureAgyPluginReady(
  check: () => Promise<Pick<AgyPluginStatus, "installed"> | null> = () =>
    queryAgyPluginStatus().catch(() => null),
): Promise<void> {
  if (agyPluginReady) return;
  const status = await check();
  if (status && !status.installed) throw new Error(AGY_PLUGIN_MISSING_ERROR);
  agyPluginReady = !!status?.installed;
}

export function executableFor(provider: CliProviderId): Promise<string> {
  const def = CLI_PROVIDERS[provider];
  return resolveExecutable(def.bin, getSettings()[def.pathPref]);
}

/** agy routes its MCP traffic through one stable endpoint: one agy turn at a time. */
let agyChain: Promise<unknown> = Promise.resolve();

const AGY_IDLE_TTL_MS = 10 * 60 * 1000;

interface PersistentAgy {
  configKey: string;
  conversationId?: string;
  child: InteractiveProcess;
  splitter: LineSplitter;
  active: {
    onLine: (line: string) => void;
    onExit: (code: number) => void;
  } | null;
  dead: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

let persistentAgy: PersistentAgy | null = null;

function disposePersistentAgy(target?: PersistentAgy | null): void {
  const w = target === undefined ? persistentAgy : target;
  if (!w) return;
  if (persistentAgy === w) persistentAgy = null;
  if (w.idleTimer !== null) {
    clearTimeout(w.idleTimer);
    w.idleTimer = null;
  }
  if (!w.dead) {
    w.dead = true;
    void w.child.closeStdin();
    w.child.kill();
  }
}

/** Close any warm persistent CLI processes (called on plugin shutdown or plugin reinstall). */
export function disposeCliProcesses(): void {
  disposePersistentAgy();
  invalidateAgyPluginReady();
}

function waitOrAbort(p: Promise<unknown>, signal?: AbortSignal): Promise<boolean> {
  if (!signal) return p.then(() => false);
  if (signal.aborted) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => resolve(true);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(false);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(false);
      },
    );
  });
}

export async function runCliTurn(
  provider: CliProviderId,
  spec: CliTurnSpec,
  opts: CliRunOptions,
): Promise<CliRunResult> {
  // 仅 MCP 对话轮次共享 agy 单一端点并串行化；一次性补全不阻塞聊天。
  if (provider === "agy" && opts.bridge) {
    const bridge = opts.bridge;
    const prev = agyChain;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    agyChain = prev.then(
      () => gate,
      () => gate,
    );
    try {
      if (await waitOrAbort(prev, opts.signal))
        return { ok: false, aborted: true, error: ABORTED_ERROR, text: "" };
      await ensureAgyPluginReady();
      setAgyRun(bridge);
      try {
        return await runPersistentAgyTurn({ ...spec, mcpUrl: mcpUrl(agyToken()) }, opts);
      } finally {
        setAgyRun(null);
      }
    } finally {
      release();
    }
  }
  if (opts.bridge) {
    const run = openRun(opts.bridge);
    try {
      return await runUnlocked(provider, { ...spec, mcpUrl: run.url }, opts);
    } finally {
      run.close();
    }
  }
  return runUnlocked(provider, spec, opts);
}

async function runPersistentAgyTurn(spec: CliTurnSpec, opts: CliRunOptions): Promise<CliRunResult> {
  if (opts.signal?.aborted) return { ok: false, aborted: true, error: ABORTED_ERROR, text: "" };
  const command = await executableFor("agy");
  const configKey = JSON.stringify([
    command,
    opts.cwd,
    spec.model || "",
    spec.effort || "",
    spec.agyMode || "",
  ]);

  const attempt = async (allowReuse: boolean): Promise<CliRunResult> => {
    let worker: PersistentAgy;
    const cachedAgy = persistentAgy;
    const reusing =
      allowReuse &&
      !!cachedAgy &&
      !cachedAgy.dead &&
      cachedAgy.configKey === configKey &&
      !!spec.resumeId &&
      cachedAgy.conversationId === spec.resumeId;
    if (reusing && cachedAgy) {
      worker = cachedAgy;
      if (worker.idleTimer !== null) {
        clearTimeout(worker.idleTimer);
        worker.idleTimer = null;
      }
    } else {
      disposePersistentAgy();
      const splitter = new LineSplitter();
      let workerRef: PersistentAgy | null = null;
      const child = await spawnInteractive(command, buildAgyStreamArgs(spec), {
        cwd: opts.cwd,
        env: { NO_COLOR: "1" },
        onStdout: (chunk) => {
          for (const line of splitter.push(chunk)) workerRef?.active?.onLine(line);
        },
      });
      worker = {
        configKey,
        ...(spec.resumeId !== undefined ? { conversationId: spec.resumeId } : {}),
        child,
        splitter,
        active: null,
        dead: false,
        idleTimer: null,
      };
      workerRef = worker;
      persistentAgy = worker;
      void child.wait().then((code) => {
        worker.dead = true;
        if (persistentAgy === worker) persistentAgy = null;
        if (worker.idleTimer !== null) {
          clearTimeout(worker.idleTimer);
          worker.idleTimer = null;
        }
        const active = worker.active;
        worker.active = null;
        active?.onExit(code);
      });
    }

    const result: CliRunResult = {
      ok: false,
      aborted: false,
      ...(worker.conversationId !== undefined ? { sessionId: worker.conversationId } : {}),
      text: "",
    };
    const parser = CLI_PROVIDERS.agy.parser();
    let settled = false;
    let sawEvent = false;
    let diedBeforeTurn = false;
    let resolveTurn!: (r: CliRunResult) => void;
    const turnDone = new Promise<CliRunResult>((r) => (resolveTurn = r));

    const finish = () => {
      if (settled) return;
      settled = true;
      worker.active = null;
      opts.signal?.removeEventListener("abort", onAbort);
      resolveTurn(result);
    };

    const onAbort = () => {
      result.aborted = true;
      result.error = ABORTED_ERROR;
      disposePersistentAgy(worker);
      finish();
    };

    const handleLine = (line: string) => {
      for (const e of parser.line(line)) {
        sawEvent = true;
        if (e.type === "session") {
          result.sessionId = e.id;
          worker.conversationId = e.id;
        } else if (e.type === "text") {
          result.text += e.delta;
        } else if (e.type === "done") {
          result.ok = e.ok;
          if (!e.ok && e.error !== undefined) result.error = e.error;
          opts.onEvent?.(e);
          if (!e.ok) disposePersistentAgy(worker);
          else worker.idleTimer = setTimeout(() => disposePersistentAgy(worker), AGY_IDLE_TTL_MS);
          finish();
          return;
        }
        opts.onEvent?.(e);
      }
    };

    worker.active = {
      onLine: handleLine,
      onExit(code) {
        worker.splitter.flush().forEach(handleLine);
        if (settled) return;
        if (reusing && !sawEvent && !result.aborted) diedBeforeTurn = true;
        result.ok = false;
        result.error = formatExitError("agy", code, stderrTail(worker.child.stderr()));
        finish();
      },
    };

    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) {
      onAbort();
      return turnDone;
    }

    try {
      await worker.child.write(formatAgyStreamTurn(spec));
    } catch (err) {
      worker.active = null;
      opts.signal?.removeEventListener("abort", onAbort);
      disposePersistentAgy(worker);
      if (reusing) return attempt(false);
      throw err;
    }

    const r = await turnDone;
    if (!opts.signal?.aborted) {
      if (diedBeforeTurn) return attempt(false);
      if (!r.ok && shouldRetryWithoutEffort("agy", spec, r.aborted, r.error || "")) {
        const { effort: _effort, ...restSpec } = spec;
        return runPersistentAgyTurn(restSpec, opts);
      }
    }
    return r;
  };

  return attempt(true);
}

async function runUnlocked(
  provider: CliProviderId,
  spec: CliTurnSpec,
  opts: CliRunOptions,
): Promise<CliRunResult> {
  const result: CliRunResult = { ok: false, aborted: false, text: "" };
  if (opts.signal?.aborted) return { ...result, aborted: true, error: ABORTED_ERROR };
  const command = await executableFor(provider);
  const inv = buildInvocation(provider, spec);
  const parser = CLI_PROVIDERS[provider].parser();
  const splitter = new LineSplitter();
  const doneRef: { event: Extract<CliEvent, { type: "done" }> | null } = { event: null };
  const handle = (line: string) => {
    for (const e of parser.line(line)) {
      if (e.type === "session") result.sessionId = e.id;
      else if (e.type === "text") result.text += e.delta;
      else if (e.type === "done") doneRef.event = e;
      opts.onEvent?.(e);
    }
  };
  const child = await spawn(command, inv.args, {
    cwd: opts.cwd,
    stdin: inv.stdin,
    env: { NO_COLOR: "1" },
    onStdout: (chunk) => splitter.push(chunk).forEach(handle),
  });
  const onAbort = () => {
    result.aborted = true;
    child.kill();
  };
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  let code = -1;
  try {
    code = await child.wait();
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
  }
  splitter.flush().forEach(handle);
  if (result.aborted) {
    result.error = ABORTED_ERROR;
  } else if (doneRef.event) {
    result.ok = doneRef.event.ok;
    if (!doneRef.event.ok && doneRef.event.error !== undefined) result.error = doneRef.event.error;
  } else {
    result.ok = code === 0;
    if (!result.ok) {
      const tail = stderrTail(child.stderr());
      if (shouldRetryWithoutEffort(provider, spec, result.aborted, tail)) {
        const { effort: _effort, ...restSpec } = spec;
        return runUnlocked(provider, restSpec, opts);
      }
      result.error = formatExitError(provider, code, tail);
    }
  }
  return result;
}

async function scratchDir(): Promise<string> {
  const dir = PathUtils.join(workspaceRoot(), "scratch");
  await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true });
  return dir;
}

const ONE_SHOT_GUARD =
  "All required input is provided directly in this message. Do not invoke any tools, MCP servers, skills, subagents, or shell/file commands; reply directly with the requested output only.";
const ONE_SHOT_IMAGE_GUARD =
  "Only inspect the attached image(s) provided with this request. Do not invoke unrelated MCP servers, skills, subagents, or shell commands; reply directly with the requested output only.";

/** One-shot text completion through a CLI (no tools, nothing persisted where the CLI allows). */
export async function cliComplete(
  modelId: string,
  input: {
    systemPrompt?: string;
    prompt: string;
    images?: { data: string; mimeType: string }[];
    reasoning?: string;
    signal?: AbortSignal;
  },
  onEvent?: (e: { type: "thinking" | "text"; text: string; thinking: string }) => void,
): Promise<string> {
  const parsed = parseCliModelId(modelId);
  if (!parsed) throw new Error(`不是 CLI 模型：${modelId}`);
  const { provider, model } = parsed;
  const def = CLI_PROVIDERS[provider];
  const s = getSettings();
  const cwd = await scratchDir();
  const hasImages = !!input.images?.length;
  const systemPrompt = !def.hasNativeNoToolsFlag
    ? [input.systemPrompt, hasImages ? ONE_SHOT_IMAGE_GUARD : ONE_SHOT_GUARD]
        .filter(Boolean)
        .join("\n\n")
    : input.systemPrompt;
  const effort = input.reasoning
    ? mapEffort(provider, input.reasoning, model, parseAgyCatalogJson(s.cliAgyCatalog))
    : undefined;
  const spec: CliTurnSpec = {
    prompt: input.prompt,
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    model,
    ...(effort !== undefined ? { effort } : {}),
    isolate: s.cliIsolateConfig,
    ephemeral: true,
  };
  if (hasImages) {
    if (def.inlineImages && input.images) spec.images = input.images;
    else {
      spec.imagePaths = await Promise.all(
        (input.images || []).map((img) => saveAttachment(cwd, img)),
      );
      if (def.autoModeOnOneShotImage) spec.agyMode = s.cliAgyMode || "auto";
    }
  }
  let text = "";
  let thinking = "";
  const r = await runCliTurn(provider, spec, {
    cwd,
    ...(input.signal ? { signal: input.signal } : {}),
    onEvent: (e) => {
      if (e.type === "text") text += e.delta;
      else if (e.type === "thinking") thinking += e.delta;
      else return;
      onEvent?.({ type: e.type, text, thinking });
    },
  });
  if (r.aborted) throw new Error("aborted");
  if (!r.ok) throw new Error(r.error || "CLI 调用失败");
  return r.text;
}

export interface CliStatus {
  provider: CliProviderId;
  ok: boolean;
  path?: string;
  version?: string;
  message: string;
}

/** Locate the CLI and read its version. */
export async function detectCli(provider: CliProviderId): Promise<CliStatus> {
  try {
    const path = await executableFor(provider);
    const r = await runCapture(path, ["--version"]);
    const version = ((r.stdout || r.stderr).trim().split("\n")[0] ?? "").slice(0, 80);
    if (r.code !== 0)
      return {
        provider,
        ok: false,
        path,
        message: `运行 --version 失败（代码 ${r.code}）：${r.stderr.trim().slice(0, 200)}`,
      };
    return { provider, ok: true, path, version, message: `${version} · ${path}` };
  } catch (e: unknown) {
    return {
      provider,
      ok: false,
      message: `${errorMessage(e)}。${CLI_PROVIDERS[provider].install}`,
    };
  }
}
