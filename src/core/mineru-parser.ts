export class ParseError extends Error {}

function paragraph(value: unknown): string {
  if (Array.isArray(value)) return value.filter((x) => typeof x === "string").join("\n");
  return typeof value === "string" ? value.trim() : "";
}

export function minerPages(content: unknown): string[] {
  const invalid = new ParseError("缺少可用的分页正文");
  if (!Array.isArray(content)) throw invalid;
  const pages: string[][] = [];
  for (const block of content) {
    const page = block?.page_idx;
    if (!Number.isInteger(page) || page < 0 || page >= 10000) throw invalid;
    while (pages.length <= page) pages.push([]);
    const text = paragraph(block.text);
    const level = block.text_level;
    const body =
      Number.isInteger(level) && level > 0 && text
        ? "#".repeat(Math.min(6, level)) + " " + text
        : text;
    for (const value of [
      body,
      block.list_items,
      block.table_caption,
      block.table_body,
      block.table_footnote,
      block.img_caption,
      block.img_footnote,
      block.code_body,
    ]) {
      const part = paragraph(value);
      if (part) pages[page]?.push(part);
    }
  }
  if (!pages.some((p) => p.length)) throw invalid;
  return pages.map((p) => p.join("\n\n"));
}

export type PdfParser = (bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) => Promise<string[]>;
const maxJson = 32 * 1024 * 1024;
const maxZip = 128 * 1024 * 1024;

async function readLimited(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (!reader) throw new ParseError("服务返回空内容");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new ParseError("解析结果过大");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

// 只流式读取分页 JSON，绝不按归档内路径释放文件。
async function readArchive(bytes: Uint8Array): Promise<unknown> {
  const file = Services.dirsvc.get("TmpD", Components.interfaces.nsIFile);
  file.append("gloss-mineru.zip");
  file.createUnique(Components.interfaces.nsIFile.NORMAL_FILE_TYPE, 0o600);
  try {
    await IOUtils.write(file.path, bytes);
    const zip = Components.classes["@mozilla.org/libjar/zip-reader;1"].createInstance(
      Components.interfaces.nsIZipReader,
    );
    zip.open(file);
    try {
      const names = zip.findEntries("*content_list.json");
      while (names.hasMore()) {
        const name = names.getNext();
        if (!/(^|[/_])content_list\.json$/.test(name)) continue;
        if (zip.getEntry(name).realSize > maxJson) throw new ParseError("分页数据过大");
        const stream = zip.getInputStream(name);
        try {
          const raw: string = await Zotero.File.getContentsAsync(stream, "UTF-8", maxJson);
          return JSON.parse(raw);
        } finally {
          stream.close();
        }
      }
      throw new ParseError("结果包缺少 content_list.json");
    } finally {
      zip.close();
    }
  } finally {
    await IOUtils.remove(file.path, { ignoreAbsent: true });
  }
}

function endpoint(raw: string, local = false): string {
  const url = new URL(raw);
  const loopback =
    local && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.protocol === "http:";
  if (url.username || url.password || (!loopback && url.protocol !== "https:"))
    throw new ParseError("需要 HTTPS 地址或本机回环地址");
  return url.href;
}

function pause(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, 2000);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export function createMinerParser(
  raw: string,
  key: string,
  request: typeof fetch = fetch,
  unzip = readArchive,
): PdfParser {
  const official = "https://mineru.net/api/v4";
  const base = endpoint(raw.trim() || official, true).replace(/\/+$/, "");
  if (/[?#]/.test(base)) throw new ParseError("Base URL 不可含查询参数或片段");
  const cloud = base === official || base === "https://mineru.net";
  if (cloud && !key) throw new ParseError("请先填写 MinerU API Key");
  const headers: Record<string, string> = key ? { Authorization: "Bearer " + key } : {};
  return async (bytes, signal) => {
    const send = async (url: string, init: RequestInit = {}) => {
      signal.throwIfAborted();
      const response = await request(url, {
        ...init,
        signal,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) throw new ParseError("服务返回 HTTP " + response.status);
      return response;
    };
    const json = async (url: string, init: RequestInit) => {
      const body = await readLimited(await send(url, init), maxJson);
      return JSON.parse(new TextDecoder().decode(body));
    };
    if (!cloud) {
      const form = new FormData();
      form.append("files", new Blob([bytes], { type: "application/pdf" }), "paper.pdf");
      form.append("return_content_list", "true");
      form.append("return_md", "false");
      form.append("return_images", "false");
      const data = await json(base + "/file_parse", { method: "POST", headers, body: form });
      const list = data?.results?.paper?.content_list;
      return minerPages(typeof list === "string" ? JSON.parse(list) : list);
    }
    const batch = await json(official + "/file-urls/batch", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        files: [{ name: "paper.pdf" }],
        enable_formula: true,
        enable_table: true,
        model_version: "vlm",
      }),
    });
    const id = batch?.data?.batch_id;
    if (batch?.code !== 0 || typeof id !== "string" || !id)
      throw new ParseError("申请上传失败，请检查密钥与额度");
    await send(endpoint(batch.data.file_urls[0]), { method: "PUT", body: bytes });
    // 只重试幂等的状态查询，避免重复上传和扣费。
    let retries = 0;
    while (true) {
      let status: {
        code: number;
        data?: { extract_result?: { state: string; full_zip_url: string }[] };
      };
      try {
        status = await json(official + "/extract-results/batch/" + encodeURIComponent(id), {
          headers,
        });
        retries = 0;
      } catch (error) {
        if (signal.aborted || retries++ >= 2) throw error;
        await pause(signal);
        continue;
      }
      const result = status?.data?.extract_result?.[0];
      if (status?.code !== 0 || result?.state === "failed")
        throw new ParseError("服务未能解析 PDF");
      if (result?.state === "done") {
        const zip = await readLimited(await send(endpoint(result.full_zip_url)), maxZip);
        return minerPages(await unzip(zip));
      }
      await pause(signal);
    }
  };
}
