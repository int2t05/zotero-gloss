import { getSettings } from "../platform/config";
import { kvDeletePrefix, kvGet, kvPrefixBytes, kvSet } from "../platform/db";
import { createMinerParser, ParseError } from "./mineru-parser";

const MINER_KV_PREFIX = "mineru:";

export function minerCacheBytes(): Promise<number> {
  return kvPrefixBytes(MINER_KV_PREFIX);
}

export function clearMinerCache(): Promise<void> {
  return kvDeletePrefix(MINER_KV_PREFIX);
}

interface PdfAttachment {
  libraryID: number;
  key: string;
  deleted?: boolean;
  isPDFAttachment(): boolean;
  getFilePathAsync(): Promise<string | false | null>;
}

async function identify(att: PdfAttachment) {
  const path = await att.getFilePathAsync();
  if (!path || att.deleted) throw new ParseError("找不到本地 PDF");
  const { size, lastModified } = await IOUtils.stat(path);
  if (!Number.isFinite(lastModified) || !size) throw new ParseError("无法确认文件指纹");
  return {
    path,
    size,
    key: MINER_KV_PREFIX + att.libraryID + "/" + att.key,
    stamp: lastModified + ":" + size,
  };
}

async function lookup(file: Awaited<ReturnType<typeof identify>>): Promise<string[] | null> {
  const raw = await kvGet(file.key);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (
      data?.stamp === file.stamp &&
      Array.isArray(data.pages) &&
      data.pages.every((p: unknown) => typeof p === "string") &&
      data.pages.some((p: string) => p.trim())
    )
      return data.pages;
  } catch {
    // 损坏记录可由下次解析覆盖。
  }
  return null;
}

export async function cachedPdf(att: PdfAttachment): Promise<string[] | null> {
  try {
    if (getSettings().minerEnabled !== true) return null;
    return await lookup(await identify(att));
  } catch {
    return null;
  }
}

const jobs = new Map<string, AbortController>();
export function cancelMiner(): void {
  for (const job of jobs.values()) job.abort();
}

export async function parsePdf(att: PdfAttachment, manual: boolean): Promise<boolean> {
  const settings = getSettings();
  if (
    settings.minerEnabled !== true ||
    (!manual && settings.minerAuto !== true) ||
    !att.isPDFAttachment?.()
  )
    return false;
  const id = att.libraryID + "/" + att.key;
  if (jobs.has(id)) return false;
  const job = new AbortController();
  jobs.set(id, job);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    job.abort();
  }, 180000);
  try {
    const file = await identify(att);
    if (!manual && (await lookup(file))) return false;
    const parser = createMinerParser(settings.minerBaseUrl, settings.minerKey.trim());
    if (file.size > 200 * 1024 * 1024) throw new ParseError("PDF 超过 200 MB");
    job.signal.throwIfAborted();
    const bytes = await IOUtils.read(file.path, { maxBytes: file.size });
    if (bytes.length !== file.size || new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-")
      throw new ParseError("附件不是有效 PDF");
    job.signal.throwIfAborted();
    const pages = await parser(bytes, job.signal);
    if ((await identify(att)).stamp !== file.stamp) throw new ParseError("文件已变化，请重新解析");
    job.signal.throwIfAborted();
    await kvSet(file.key, JSON.stringify({ stamp: file.stamp, pages }));
    return true;
  } catch (error) {
    if (job.signal.aborted) throw new ParseError(timedOut ? "解析超时" : "已取消解析");
    if (error instanceof ParseError) throw error;
    throw new ParseError("请检查服务地址、连接和文件状态");
  } finally {
    clearTimeout(timer);
    jobs.delete(id);
  }
}
