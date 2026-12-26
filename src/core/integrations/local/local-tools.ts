import { localScript, readBytes, truncation } from "./local-process";
import { localCommands } from "../../../shared/local-commands";
import { Type } from "@earendil-works/pi-ai";
import { getSettings } from "../../platform/config";
import { ok, tool, type Tool } from "../common";

const editChars = 65536;
const python = "/usr/bin/python3";

function absolute(path: string): string {
  if (
    !path.startsWith("/") ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(path) ||
    path
      .slice(1)
      .split("/")
      .some((p) => !p || p === "." || p === ".." || p.trim() !== p)
  )
    throw new Error("需要无歧义的本机绝对路径");
  return path;
}

function hostFile(path: string) {
  const file = Components.classes["@mozilla.org/file/local;1"].createInstance(
    Components.interfaces.nsIFile,
  );
  file.initWithPath(path);
  return file;
}

// 此处只为注册和确认提供预检。实际访问由隔离进程基于目录句柄完成。
function checkPath(path: string, kind: "directory" | "read" | "edit"): boolean {
  let prefix = "";
  for (const part of path.slice(1).split("/")) {
    prefix += "/" + part;
    const file = hostFile(prefix);
    const creating = prefix === path && kind === "edit" && !file.exists();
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
    if (Services.appinfo.OS !== "Linux" || !hostFile(python).isExecutable()) return [];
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

type Request = { path: string } & (
  | { kind: "read" }
  | { kind: "edit"; content: string; exists: boolean }
  | { kind: "directory"; args: string[] }
);
interface Process {
  stdout: { readString(): Promise<string> };
  stdin: { write(data: string): Promise<void>; close(): Promise<void> };
  wait(): Promise<{ exitCode: number }>;
  kill(delay: number): void;
}

async function runLocal(
  request: Request,
  recheck: () => void,
  signal?: AbortSignal,
): Promise<string> {
  const limit = request.kind === "read" ? readBytes + truncation.length : 16384;
  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  let child: Process | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new Error("本机操作已取消"));
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => reject(new Error("本机操作超时")), 10000);
  });
  const run = async () => {
    const proc: Process = await Subprocess.call({
      command: python,
      arguments: ["-I", "-S", "-B", "-c", localScript],
      workdir: "/",
      environment: { LC_ALL: "C.UTF-8" },
      environmentAppend: false,
      stderr: "stdout",
    });
    if (stopped) {
      proc.kill(0);
      return "";
    }
    child = proc;
    recheck();
    await proc.stdin.write(JSON.stringify(request));
    await proc.stdin.close();
    let output = "";
    for (;;) {
      const chunk = await proc.stdout.readString();
      if (!chunk) break;
      output = (output + chunk).slice(0, limit + 1);
    }
    const { exitCode } = await proc.wait();
    if (exitCode !== 0) throw new Error("本机操作失败，路径或文件可能已变化");
    return output.length > limit ? output.slice(0, limit) + truncation : output;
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
        (root) => current.includes(root) && (root === path || path.startsWith(root + "/")),
      )
    )
      throw new Error("路径未授权或请求已取消");
    return { path, exists: checkPath(path, kind) };
  };
  return [
    tool({
      name: "read",
      label: "读取本机文本",
      description: "Read up to " + readBytes / 1024 + " KiB of a UTF-8 text file." + scope,
      parameters: Type.Object({ path: Type.String() }),
      async execute(_, params, signal) {
        const { path } = check(params.path, "read", signal);
        const recheck = () => check(path, "read", signal);
        const text = await runLocal({ kind: "read", path }, recheck, signal);
        recheck();
        return ok(text);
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
        if (typeof content !== "string" || content.length > editChars)
          throw new Error("文本限 " + editChars + " 字符");
        confirmOnce(
          (exists ? "覆盖整个文件（原权限将重置为仅本人读写）" : "新建文件（仅本人读写）") +
            "\n" +
            path +
            "\n\n" +
            content.length +
            " 字符\n" +
            JSON.stringify(content.slice(0, 500)) +
            (content.length > 500 ? "…" : ""),
        );
        const recheck = () => {
          if (check(path, "edit", signal).exists !== exists) throw new Error("目标已变化");
        };
        recheck();
        await runLocal({ kind: "edit", path, content, exists }, recheck, signal);
        return ok("已写入");
      },
    }),
    tool({
      name: "bash",
      label: "执行本机命令",
      description:
        "Run only these exact read-only commands after confirmation: " +
        localCommands.join(", ") +
        scope,
      parameters: Type.Object({ cwd: Type.String(), command: Type.String() }),
      async execute(_, params, signal) {
        const { path } = check(params.cwd, "directory", signal);
        const command = params.command;
        if (!localCommands.some((c) => c === command)) throw new Error("只允许预设的只读命令");
        confirmOnce(
          "以当前用户权限执行只读命令，输出将发送给模型。\n工作目录 " + path + "\n命令 " + command,
        );
        check(path, "directory", signal);
        const result = await runLocal(
          { kind: "directory", path, args: command.split(" ") },
          () => check(path, "directory", signal),
          signal,
        );
        check(path, "directory", signal);
        return ok(result);
      },
    }),
  ];
}
