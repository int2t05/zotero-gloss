import { Type } from "@earendil-works/pi-ai";
import { getSettings } from "../config";
import { ok, tool, type Tool } from "./common";

// Gecko 的 Windows nsIFile.isSymlink() 恒为 false。直接拒绝所有重解析点（含 junction）。
function windowsAttributes(path: string): number {
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  const kernel = ctypes.open("kernel32.dll");
  try {
    const attributes = kernel.declare(
      "GetFileAttributesW",
      ctypes.winapi_abi,
      ctypes.uint32_t,
      ctypes.char16_t.ptr,
    );
    const attrs = attributes(path);
    if (attrs === 0xffffffff && ctypes.winLastError !== 2) throw new Error("无法检查文件属性");
    return attrs;
  } finally {
    kernel.close();
  }
}

function absolute(path: string): string {
  const win = Zotero.isWin;
  const p = win ? path.replaceAll("/", "\\") : path;
  const parts = p.slice(win ? 3 : 1).split(win ? "\\" : "/");
  if (
    !(win ? /^[A-Za-z]:\\/.test(p) : p.startsWith("/")) ||
    /[\p{Cc}\p{Cf}]/u.test(p) ||
    parts.some(
      (s) =>
        !s ||
        s === "." ||
        s === ".." ||
        s.trim() !== s ||
        (win &&
          (/[<>:"|?*]|\.$/.test(s) ||
            /^(con|nul|aux|prn|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(s))),
    )
  )
    throw new Error("需要无歧义的本机绝对路径");
  return p;
}

function checkPath(path: string, kind: "directory" | "read" | "edit"): boolean {
  const win = Zotero.isWin;
  const sep = win ? "\\" : "/";
  let prefix = path.slice(0, win ? 2 : 0);
  for (const part of path.slice(prefix.length + 1).split(sep)) {
    prefix += sep + part;
    const file = Components.classes["@mozilla.org/file/local;1"].createInstance(
      Components.interfaces.nsIFile,
    );
    file.initWithPath(prefix);
    const creating = prefix === path && kind === "edit" && !file.exists();
    if (win) {
      const attrs = windowsAttributes(prefix);
      if (attrs === 0xffffffff && creating) return false;
      if (!Number.isInteger(attrs) || attrs === 0xffffffff || attrs & 0x400)
        throw new Error("拒绝重解析点或不可访问的路径");
    } else {
      // exists 会跟随链接，缺失目标也要用 lstat 区分悬空链接和新文件。
      try {
        if (file.isSymlink() !== false) throw new Error("拒绝符号链接");
      } catch (error) {
        if (
          creating &&
          typeof error === "object" &&
          error !== null &&
          "result" in error &&
          typeof error.result === "number" &&
          error.result === Components.results.NS_ERROR_FILE_NOT_FOUND
        )
          return false;
        throw error;
      }
    }
    if (prefix !== path || kind === "directory") {
      if (!file.isDirectory()) throw new Error("目录不可用");
    } else if (!file.isFile() || file.isSpecial()) throw new Error("需要普通文件");
  }
  return true;
}

function roots(): string[] {
  const { localToolsEnabled, localToolRoots } = getSettings();
  if (localToolsEnabled !== true || typeof localToolRoots !== "string") return [];
  try {
    return localToolRoots
      .split(/\r?\n/)
      .filter(Boolean)
      .map(absolute)
      .filter((p) => checkPath(p, "directory"));
  } catch {
    return [];
  }
}

function confirmOnce(detail: string): void {
  const win = Zotero.getMainWindow();
  const prompt = Services.prompt;
  if (
    !win ||
    win.closed ||
    !prompt.STD_YES_NO_BUTTONS ||
    !prompt.BUTTON_POS_1_DEFAULT ||
    prompt.confirmEx(
      win,
      "Gloss · 本机工具",
      detail,
      prompt.STD_YES_NO_BUTTONS | prompt.BUTTON_POS_1_DEFAULT | prompt.BUTTON_DELAY_ENABLE,
      null,
      null,
      null,
      null,
      {},
    ) !== 0
  )
    throw new Error("未获本次授权");
}

const commands = new Map([
  ["ls", "dir /b"],
  ["ls -la", "dir /a"],
  ["pwd", "cd"],
  ["date", "date /t"],
]);

interface Process {
  stdout: { readString(): Promise<string> };
  stdin: { close(): Promise<void> };
  wait(): Promise<{ exitCode: number }>;
  kill(delay: number): void;
}

// 只运行固定系统程序，不查找用户 PATH，也不将模型参数拼入解释器。
async function runCommand(command: string, cwd: string, signal?: AbortSignal): Promise<string> {
  const win = Zotero.isWin;
  const [binary, ...args] = command.split(" ");
  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  let child: Process | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new Error("命令已取消"));
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => reject(new Error("命令超时")), 10000);
  });
  const run = async () => {
    const proc: Process = await Subprocess.call({
      command: win
        ? PathUtils.join(Services.dirsvc.get("SysD", Components.interfaces.nsIFile).path, "cmd.exe")
        : "/bin/" + binary,
      arguments: win ? ["/d", "/c", ...String(commands.get(command)).split(" ")] : args,
      workdir: cwd,
      environment: {},
      environmentAppend: false,
      stderr: "stdout",
    });
    if (stopped) {
      proc.kill(0);
      return "";
    }
    child = proc;
    await proc.stdin.close();
    let output = "";
    for (;;) {
      const chunk = await proc.stdout.readString();
      if (!chunk) break;
      output = (output + chunk).slice(0, 16385);
    }
    const { exitCode } = await proc.wait();
    return (
      "退出码 " +
      exitCode +
      "\n" +
      output.slice(0, 16384) +
      (output.length > 16384 ? "\n[已截断]" : "")
    );
  };
  try {
    return await Promise.race([run(), interrupted]);
  } catch (error) {
    stopped = true;
    child?.kill(0);
    throw error;
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

export function localTools(): Tool[] {
  const allowed = roots();
  if (!allowed.length) return [];
  const scope = " Absolute paths under: " + JSON.stringify(allowed);
  const check = (input: string, kind: "directory" | "read" | "edit", signal?: AbortSignal) => {
    const path = absolute(input);
    const current = roots();
    if (
      signal?.aborted ||
      !allowed.some(
        (root) =>
          current.includes(root) &&
          (root === path || path.startsWith(root + (Zotero.isWin ? "\\" : "/"))),
      )
    )
      throw new Error("路径未授权或请求已取消");
    return { path, exists: checkPath(path, kind) };
  };
  return [
    tool({
      name: "read",
      label: "读取本机文本",
      description: "Read up to 64 KiB of a UTF-8 text file." + scope,
      parameters: Type.Object({ path: Type.String() }),
      async execute(_, params, signal) {
        const { path } = check(params.path, "read", signal);
        const bytes: Uint8Array = await IOUtils.read(path, { maxBytes: 65537 });
        check(path, "read", signal);
        const more = bytes.length > 65536;
        return ok(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, 65536), {
            stream: more,
          }) + (more ? "\n[已截断]" : ""),
        );
      },
    }),
    tool({
      name: "edit",
      label: "写入本机文本",
      description: "Create or replace an entire UTF-8 file after user confirmation." + scope,
      parameters: Type.Object({ path: Type.String(), content: Type.String() }),
      async execute(_, params, signal) {
        const { path, exists } = check(params.path, "edit", signal);
        const content = params.content;
        if (typeof content !== "string" || content.length > 65536)
          throw new Error("文本限 65536 字符");
        confirmOnce(
          (exists ? "覆盖整个文件" : "新建文件") +
            "\n" +
            path +
            "\n\n" +
            content.length +
            " 字符\n" +
            JSON.stringify(content.slice(0, 500)) +
            (content.length > 500 ? "…" : ""),
        );
        if (check(path, "edit", signal).exists !== exists) throw new Error("目标已变化");
        // 同目录替换，避免原地改写硬链接指向的其他文件。
        await IOUtils.writeUTF8(
          path,
          content,
          exists ? { tmpPath: path + "." + crypto.randomUUID() + ".tmp" } : { mode: "create" },
        );
        return ok("已写入");
      },
    }),
    tool({
      name: "bash",
      label: "执行本机命令",
      description:
        "Run only these exact read-only commands after confirmation: " +
        [...commands.keys()].join(", ") +
        scope,
      parameters: Type.Object({ cwd: Type.String(), command: Type.String() }),
      async execute(_, params, signal) {
        const { path } = check(params.cwd, "directory", signal);
        const command = params.command;
        if (!commands.has(command)) throw new Error("只允许预设的只读命令");
        confirmOnce(
          "以当前用户权限执行只读命令，输出将发送给模型。\n工作目录 " +
            path +
            "\n命令 " +
            (Zotero.isWin ? commands.get(command) : command),
        );
        check(path, "directory", signal);
        const result = await runCommand(command, path, signal);
        check(path, "directory", signal);
        return ok(result);
      },
    }),
  ];
}
