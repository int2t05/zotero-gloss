import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, mkdir, readFile, writeFile, rename, rm, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

async function readConfig() {
  const path = join(homedir(), ".config", "zotero-gloss", "smoke.env");
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw new Error("无法打开 smoke.env");
  });
  if (!file) return null;
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o777) !== 0o600 ||
      stat.size > 16384
    )
      throw new Error("smoke.env 须为本人所有的 600 普通文件（≤16 KiB）");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

export async function loadLiveConfig(
  { liveMode: mode, keep, platform = process.platform, ci = process.env.CI },
  read = readConfig,
) {
  if (mode === "offline") return { skipped: true, detail: "--offline" };
  if (mode === "auto" && ci) return { skipped: true, detail: "CI" };
  if (platform !== "linux") {
    if (mode === "required") throw new Error("真实推理仅支持 Linux");
    return { skipped: true, detail: "仅 Linux 启用" };
  }
  const raw = await read();
  if (raw === null) {
    if (mode === "required") throw new Error("缺少 smoke.env");
    return { skipped: true, detail: "未配置 smoke.env" };
  }
  if (keep) throw new Error("--keep 与真实推理不兼容，请使用 --offline 或移除 --keep");
  try {
    const { API_KEY: key, OPENAI_BASE_URL: base, OPENAI_MODEL: model } = parseEnv(raw);
    const url = new URL(base);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !key?.trim() ||
      /\s/.test(key) ||
      !model?.trim() ||
      /\s/.test(model)
    )
      throw new Error();
    return {
      skipped: false,
      config: { apiKey: key, model, baseUrl: url.href.replace(/\/+$/, "") },
    };
  } catch {
    throw new Error("smoke.env 配置无效，请检查 API_KEY、OPENAI_BASE_URL（HTTPS）和 OPENAI_MODEL");
  }
}

// 截图目录会被清理，另外保留最近一轮可读取的脱敏轨迹。
export async function archiveTrace(
  outDir,
  directory = join(homedir(), ".local", "state", "zotero-gloss", "smoke"),
) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (
    !info.isDirectory() ||
    (process.platform === "linux" && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  )
    throw Error("请检查 trace 归档目录权限");
  const tmp = join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(tmp, await readFile(join(outDir, "trace.jsonl")), { flag: "wx", mode: 0o600 });
    await rename(tmp, join(directory, "trace.jsonl"));
  } finally {
    await rm(tmp, { force: true });
  }
}
