/**
 * Child processes via Firefox's Subprocess module. Zotero started from the Dock
 * gets a minimal PATH, so executables are looked up on the login shell's PATH
 * plus the usual install locations (Homebrew, npm/bun/volta globals, ~/.local).
 */
interface SubprocessModule {
  call(options: Record<string, unknown>): Promise<GeckoSubprocessProcess>;
  pathSearch(command: string, environment?: Record<string, string>): Promise<string>;
  // typings/globals.d.ts 尚未声明 getEnvironment 与 ERROR_BAD_EXECUTABLE。
  getEnvironment(): Record<string, string | undefined>;
  readonly ERROR_BAD_EXECUTABLE: number;
}

let subprocessModule: SubprocessModule | null = null;
function sp(): SubprocessModule {
  if (!subprocessModule) {
    const mod = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs").Subprocess;
    if (!mod) throw new Error("Subprocess module unavailable");
    subprocessModule = mod as SubprocessModule;
  }
  return subprocessModule;
}

function errorMessage(err: unknown): string {
  if (err !== null && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}

export interface ChildProcess {
  /** Resolves with the exit code. */
  wait(): Promise<number>;
  kill(): void;
  stderr(): string;
}

export interface InteractiveProcess extends ChildProcess {
  write(data: string): Promise<void>;
  closeStdin(): Promise<void>;
}

let pathPromise: Promise<string> | null = null;

/** 失效已缓存的 PATH 搜索路径，下次解析可执行文件时重新探测。 */
export function invalidateSearchPath(): void {
  pathPromise = null;
}

/** 在超时保护下执行异步任务：`finally` 必清定时器，异常时尝试终止关联子进程。 */
export async function withProcessTimeout<T>(
  kill: () => void,
  timeoutMs: number,
  run: () => Promise<T>,
): Promise<T> {
  const safeKill = () => {
    try {
      kill();
    } catch {
      // 进程可能已退出
    }
  };
  const timer = setTimeout(safeKill, timeoutMs);
  try {
    return await run();
  } catch (err) {
    safeKill();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function isWindows(): boolean {
  return !!Zotero.isWin;
}

function sep(): string {
  return isWindows() ? ";" : ":";
}

function home(): string {
  try {
    return Services.dirsvc.get("Home", Components.interfaces.nsIFile).path;
  } catch {
    return "";
  }
}

/** 从 `.npmrc` 文本中解析 `prefix=` 配置（忽略注释与引号）。 */
export function parseNpmrcPrefix(content: string): string {
  for (const raw of String(content || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const m = line.match(/^prefix\s*=\s*(.+?)\s*$/i);
    if (!m?.[1]) continue;
    return m[1].replace(/^(['"])(.*)\1$/, "$2").trim();
  }
  return "";
}

/** Windows 额外可执行文件搜索目录（覆盖自定义 npm prefix 与常见安装位置，按优先级去重）。 */
export function winExtraDirs(
  env: Record<string, string | undefined>,
  homeDir: string,
  npmPrefix = "",
): string[] {
  const appData = (env["APPDATA"] || "").trim();
  const localAppData = (env["LOCALAPPDATA"] || "").trim();
  const volta = (env["VOLTA_HOME"] || "").trim() || (localAppData && `${localAppData}\\Volta`);
  const programFiles = (env["ProgramFiles"] || env["PROGRAMFILES"] || "").trim();
  const raw = [
    (env["NPM_CONFIG_PREFIX"] || env["npm_config_prefix"] || "").trim(),
    npmPrefix.trim(),
    localAppData && `${localAppData}\\agy\\bin`,
    appData && `${appData}\\npm`,
    homeDir && `${homeDir}\\.local\\bin`,
    homeDir && `${homeDir}\\.bun\\bin`,
    volta && `${volta}\\bin`,
    (env["NVM_SYMLINK"] || "").trim(),
    programFiles && `${programFiles}\\nodejs`,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of raw) {
    const norm = dir.replace(/[\\/]+$/, "");
    if (!norm) continue;
    const key = norm.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
}

/** 读取 Windows 自定义 npm 全局目录：优先环境变量与 `~/.npmrc`，缺失时回退执行 `npm prefix -g`。 */
async function winNpmPrefix(
  env: Record<string, string | undefined>,
  homeDir: string,
  prelimPath: string,
): Promise<string> {
  const fromEnv = (env["NPM_CONFIG_PREFIX"] || env["npm_config_prefix"] || "").trim();
  if (fromEnv) return fromEnv;
  if (homeDir) {
    try {
      const content = await IOUtils.readUTF8(`${homeDir}\\.npmrc`);
      const fromFile = parseNpmrcPrefix(content);
      if (fromFile) return fromFile;
    } catch {
      // 用户目录可能没有 .npmrc，继续回退到 npm prefix -g
    }
  }
  try {
    let npmCmd = "";
    for (const candidate of winSearchCandidates("npm", prelimPath, env["PATHEXT"])) {
      if (await isRegularExecutable(candidate)) {
        npmCmd = candidate;
        break;
      }
    }
    if (!npmCmd) return "";
    const proc = await sp().call({
      command: npmCmd,
      arguments: ["prefix", "-g"],
      environment: { PATH: prelimPath },
      environmentAppend: true,
      stderr: "ignore",
    });
    await proc.stdin?.close().catch(() => undefined);
    let out = "";
    let exitCode = -1;
    await withProcessTimeout(
      () => proc.kill(),
      5000,
      async () => {
        out = await readAll(proc.stdout, 4096);
        ({ exitCode } = await proc.wait());
      },
    );
    if (exitCode !== 0) return "";
    return (
      out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean) || ""
    );
  } catch (e) {
    Zotero.debug(`[Gloss] Windows npm prefix lookup failed: ${e}`);
    return "";
  }
}

function extraDirs(): string[] {
  const h = home();
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    `${h}/.local/bin`,
    `${h}/.npm-global/bin`,
    `${h}/.bun/bin`,
    `${h}/.volta/bin`,
    `${h}/bin`,
    "/usr/bin",
    "/bin",
  ];
}

const WIN_EXEC_EXT_RE = /\.(exe|com|cmd|bat)$/i;

/**
 * Executable extensions for Windows CreateProcessW / Subprocess, preferring native PE binaries
 * (.exe, .com) over cmd.exe batch shims (.cmd, .bat) and ignoring extensionless POSIX shims.
 */
export function winExecExtensions(pathext?: string): string[] {
  const fromEnv = String(pathext || "")
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => WIN_EXEC_EXT_RE.test(e));
  const all = [...new Set([...fromEnv, ".exe", ".com", ".cmd", ".bat"])];
  const native = all.filter((e) => e === ".exe" || e === ".com");
  const batch = all.filter((e) => e !== ".exe" && e !== ".com");
  return [...native, ...batch];
}

/** Ordered candidate paths for a Windows executable lookup (never returns extensionless shims). */
export function winSearchCandidates(name: string, pathEnv: string, pathext?: string): string[] {
  const dirs = String(pathEnv || "")
    .split(";")
    .map((d) => d.trim().replace(/[\\/]+$/, ""))
    .filter(Boolean);
  const hasExt = WIN_EXEC_EXT_RE.test(name);
  const exts = hasExt ? [""] : winExecExtensions(pathext);
  const out: string[] = [];
  for (const dir of dirs) {
    for (const ext of exts) out.push(`${dir}\\${name}${ext}`);
  }
  return out;
}

async function isRegularExecutable(path: string): Promise<boolean> {
  try {
    const st = await IOUtils.stat(path);
    return !!st && st.type !== "directory";
  } catch {
    return false;
  }
}

async function readAll(pipe: GeckoSubprocessProcess["stdout"], limit = 1 << 20): Promise<string> {
  let out = "";
  for (;;) {
    const chunk = await pipe.readString();
    if (!chunk) break;
    if (out.length < limit) out += chunk;
  }
  return out;
}

/** PATH of the user's login shell (once per app run, ≤ 8 s). */
async function loginShellPath(): Promise<string> {
  if (isWindows()) return "";
  const env = sp().getEnvironment();
  const envShell = env["SHELL"];
  const shell = envShell && /^\/[\w/.-]+$/.test(envShell) ? envShell : "/bin/zsh";
  try {
    const proc = await sp().call({
      command: shell,
      arguments: ["-ilc", 'printf "__ZPATH__%s__ZPATH__" "$PATH"'],
      stderr: "ignore",
    });
    await proc.stdin?.close().catch(() => undefined);
    const out = await withProcessTimeout(
      () => proc.kill(),
      8000,
      async () => {
        const text = await readAll(proc.stdout);
        await proc.wait();
        return text;
      },
    );
    return out.match(/__ZPATH__(.*?)__ZPATH__/s)?.[1] || "";
  } catch (e) {
    Zotero.debug(`[Gloss] login shell PATH lookup failed: ${e}`);
    return "";
  }
}

export async function searchPath(): Promise<string> {
  if (!pathPromise) {
    pathPromise = (async () => {
      const env = sp().getEnvironment();
      const envPath = String(env["PATH"] || "");
      if (isWindows()) {
        const h = home();
        const prelim = [
          ...new Set([...envPath.split(";"), ...winExtraDirs(env, h)].filter(Boolean)),
        ].join(";");
        const npmPrefix = await winNpmPrefix(env, h, prelim);
        const parts = [...envPath.split(";"), ...winExtraDirs(env, h, npmPrefix)];
        return [...new Set(parts.filter(Boolean))].join(";");
      }
      const login = await loginShellPath();
      const parts = [...login.split(sep()), ...envPath.split(sep()), ...extraDirs()];
      return [...new Set(parts.filter(Boolean))].join(sep());
    })().catch((err) => {
      pathPromise = null;
      throw err;
    });
  }
  return pathPromise;
}

/** Absolute path of an executable: a configured path, or a PATH lookup. */
export async function resolveExecutable(name: string, configured?: string): Promise<string> {
  const custom = (configured || "").trim();
  if (custom) {
    if (isWindows() && !WIN_EXEC_EXT_RE.test(custom)) {
      for (const ext of winExecExtensions(sp().getEnvironment()["PATHEXT"])) {
        if (await isRegularExecutable(custom + ext)) return custom + ext;
      }
    }
    if (!(await isRegularExecutable(custom))) throw new Error(`找不到可执行文件：${custom}`);
    return custom;
  }
  const path = await searchPath();
  if (isWindows()) {
    for (const candidate of winSearchCandidates(name, path, sp().getEnvironment()["PATHEXT"])) {
      if (await isRegularExecutable(candidate)) return candidate;
    }
    throw new Error(`在 PATH 中找不到 ${name}`);
  }
  try {
    return await sp().pathSearch(name, { PATH: path });
  } catch (e: unknown) {
    const errCode =
      typeof e === "object" && e !== null && "errorCode" in e ? e.errorCode : undefined;
    if (errCode === sp().ERROR_BAD_EXECUTABLE) {
      throw new Error(`在 PATH 中找不到 ${name}`);
    }
    throw new Error(`查找 ${name} 失败：${errorMessage(e)}`);
  }
}

export interface SpawnOptions {
  cwd?: string;
  /** Extra environment variables (merged into Zotero's environment). */
  env?: Record<string, string>;
  /** Written to stdin, which is then closed. */
  stdin?: string;
  onStdout(chunk: string): void;
}

async function startProcess(
  command: string,
  args: string[],
  opts: SpawnOptions,
  keepStdinOpen: boolean,
): Promise<InteractiveProcess> {
  const environment = { PATH: await searchPath(), ...(opts.env || {}) };
  const proc = await sp().call({
    command,
    arguments: args,
    workdir: opts.cwd || null,
    environment,
    environmentAppend: true,
    stderr: "pipe",
  });
  let stderr = "";
  const pumpErr = (async () => {
    for (;;) {
      const c = await proc.stderr.readString().catch(() => "");
      if (!c) break;
      stderr = (stderr + c).slice(-16000);
    }
  })();
  const pumpOut = (async () => {
    for (;;) {
      const c = await proc.stdout.readString().catch(() => "");
      if (!c) break;
      try {
        opts.onStdout(c);
      } catch (e) {
        Zotero.logError(e);
      }
    }
  })();
  if (opts.stdin) await proc.stdin?.write(opts.stdin).catch(() => undefined);
  if (!keepStdinOpen) await proc.stdin?.close().catch(() => undefined);
  return {
    async wait() {
      const { exitCode } = await proc.wait();
      await Promise.all([pumpOut, pumpErr]);
      return exitCode;
    },
    kill() {
      try {
        proc.kill(1500);
      } catch {
        // already gone
      }
    },
    stderr: () => stderr,
    async write(data: string) {
      await proc.stdin?.write(data);
    },
    async closeStdin() {
      await proc.stdin?.close().catch(() => undefined);
    },
  };
}

export async function spawn(
  command: string,
  args: string[],
  opts: SpawnOptions,
): Promise<ChildProcess> {
  return startProcess(command, args, opts, false);
}

export async function spawnInteractive(
  command: string,
  args: string[],
  opts: Omit<SpawnOptions, "stdin">,
): Promise<InteractiveProcess> {
  return startProcess(command, args, opts, true);
}

/** Run a command to completion and return its output (for version checks). */
export async function runCapture(
  command: string,
  args: string[],
  timeoutMs = 15000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  const child = await spawn(command, args, { onStdout: (c) => (stdout += c) });
  return withProcessTimeout(
    () => child.kill(),
    timeoutMs,
    async () => {
      const code = await child.wait();
      return { code, stdout, stderr: child.stderr() };
    },
  );
}
