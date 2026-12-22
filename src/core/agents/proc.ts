/**
 * Child processes via Firefox's Subprocess module. Zotero started from the Dock
 * gets a minimal PATH, so executables are looked up on the login shell's PATH
 * plus the usual install locations (Homebrew, npm/bun/volta globals, ~/.local).
 */
let subprocessModule: any = null;
function sp(): any {
  if (!subprocessModule) subprocessModule = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs").Subprocess;
  return subprocessModule;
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

function extraDirs(): string[] {
  if (isWindows()) {
    const env = sp().getEnvironment();
    const appData = env.APPDATA || "";
    const localAppData = env.LOCALAPPDATA || "";
    const volta = env.VOLTA_HOME || (localAppData && `${localAppData}\\Volta`);
    const h = home();
    return [
      localAppData && `${localAppData}\\agy\\bin`,
      appData && `${appData}\\npm`,
      h && `${h}\\.local\\bin`,
      h && `${h}\\.bun\\bin`,
      volta && `${volta}\\bin`,
    ].filter(Boolean);
  }
  const h = home();
  return ["/opt/homebrew/bin", "/usr/local/bin", `${h}/.local/bin`, `${h}/.npm-global/bin`, `${h}/.bun/bin`, `${h}/.volta/bin`, `${h}/bin`, "/usr/bin", "/bin"];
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

async function readAll(pipe: any, limit = 1 << 20): Promise<string> {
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
  const shell = env.SHELL && /^\/[\w/.-]+$/.test(env.SHELL) ? env.SHELL : "/bin/zsh";
  try {
    const proc = await sp().call({ command: shell, arguments: ["-ilc", 'printf "__ZPATH__%s__ZPATH__" "$PATH"'], stderr: "ignore" });
    await proc.stdin.close().catch(() => undefined);
    const timer = setTimeout(() => proc.kill(), 8000);
    const out = await readAll(proc.stdout);
    clearTimeout(timer);
    await proc.wait();
    return out.match(/__ZPATH__(.*?)__ZPATH__/s)?.[1] || "";
  } catch (e) {
    Zotero.debug(`[ZoteroPi] login shell PATH lookup failed: ${e}`);
    return "";
  }
}

export async function searchPath(): Promise<string> {
  if (!pathPromise) {
    pathPromise = loginShellPath().then((login) => {
      const parts = [...login.split(sep()), ...String(sp().getEnvironment().PATH || "").split(sep()), ...extraDirs()];
      return [...new Set(parts.filter(Boolean))].join(sep());
    });
  }
  return pathPromise;
}

/** Absolute path of an executable: a configured path, or a PATH lookup. */
export async function resolveExecutable(name: string, configured?: string): Promise<string> {
  const custom = (configured || "").trim();
  if (custom) {
    if (isWindows() && !WIN_EXEC_EXT_RE.test(custom)) {
      for (const ext of winExecExtensions(sp().getEnvironment().PATHEXT)) {
        if (await isRegularExecutable(custom + ext)) return custom + ext;
      }
    }
    if (!(await isRegularExecutable(custom))) throw new Error(`找不到可执行文件：${custom}`);
    return custom;
  }
  const path = await searchPath();
  if (isWindows()) {
    for (const candidate of winSearchCandidates(name, path, sp().getEnvironment().PATHEXT)) {
      if (await isRegularExecutable(candidate)) return candidate;
    }
    throw new Error(`在 PATH 中找不到 ${name}`);
  }
  try {
    return await sp().pathSearch(name, { PATH: path });
  } catch (e: any) {
    if (e?.errorCode === sp().ERROR_BAD_EXECUTABLE) {
      throw new Error(`在 PATH 中找不到 ${name}`);
    }
    throw new Error(`查找 ${name} 失败：${e?.message || e}`);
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

async function startProcess(command: string, args: string[], opts: SpawnOptions, keepStdinOpen: boolean): Promise<InteractiveProcess> {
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
  if (opts.stdin) await proc.stdin.write(opts.stdin).catch(() => undefined);
  if (!keepStdinOpen) await proc.stdin.close().catch(() => undefined);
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
      await proc.stdin.write(data);
    },
    async closeStdin() {
      await proc.stdin.close().catch(() => undefined);
    },
  };
}

export async function spawn(command: string, args: string[], opts: SpawnOptions): Promise<ChildProcess> {
  return startProcess(command, args, opts, false);
}

export async function spawnInteractive(command: string, args: string[], opts: Omit<SpawnOptions, "stdin">): Promise<InteractiveProcess> {
  return startProcess(command, args, opts, true);
}

/** Run a command to completion and return its output (for version checks). */
export async function runCapture(command: string, args: string[], timeoutMs = 15000): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  const child = await spawn(command, args, { onStdout: (c) => (stdout += c) });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  const code = await child.wait();
  clearTimeout(timer);
  return { code, stdout, stderr: child.stderr() };
}
