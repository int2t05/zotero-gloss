import { getWebMcpConfig, type WebMcpConfig } from "../../platform/config";

type WebCall =
  | { name: "web_search"; arguments: { query: string; max_results: number } }
  | { name: "web_fetch"; arguments: { url: string; offset: number } };
type Fallback = { fallback: "configured" | "free" };
const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("MCP 响应无效");
}

async function* chunks(response: Response) {
  const reader = response.body?.getReader();
  check(reader);
  const decoder = new TextDecoder();
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      check(size <= 2 * 1024 * 1024);
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function* events(response: Response) {
  let buffer = "";
  for await (const chunk of chunks(response)) {
    buffer += chunk;
    for (;;) {
      const end = buffer.search(/\r?\n\r?\n/);
      if (end < 0) break;
      const lines = buffer.slice(0, end).split(/\r?\n/);
      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
      const data = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.replace(/^data: ?/, ""))
        .join("\n");
      if (data)
        yield {
          type:
            lines
              .find((line) => line.startsWith("event:"))
              ?.slice(6)
              .trim() || "message",
          data,
        };
    }
  }
}

function resultOf(message: unknown, id: number): Record<string, unknown> {
  check(
    message &&
      typeof message === "object" &&
      "jsonrpc" in message &&
      message.jsonrpc === "2.0" &&
      "id" in message &&
      message.id === id &&
      !("error" in message) &&
      "result" in message,
  );
  const result = message.result;
  check(result && typeof result === "object" && !Array.isArray(result));
  return result as Record<string, unknown>;
}

async function readMessage(stream: ReturnType<typeof events>, id: number) {
  for (;;) {
    const { value, done } = await stream.next();
    check(!done && value.type === "message");
    const message: unknown = JSON.parse(value.data);
    if (message && typeof message === "object" && "method" in message && !("id" in message))
      continue;
    return resultOf(message, id);
  }
}

async function invoke(config: WebMcpConfig, call: WebCall, signal: AbortSignal) {
  const headers = new Headers({
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  });
  if (config.headerName) headers.set(config.headerName, config.headerValue);
  const options: RequestInit = {
    signal,
    redirect: "error",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  };
  let seq = 0;
  let endpoint = config.url;
  let legacy: ReturnType<typeof events> | undefined;
  async function send(method: string, params: unknown) {
    const notification = method === "notifications/initialized";
    const id = notification ? undefined : ++seq;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });

    const post = () =>
      fetch(endpoint, { ...options, method: "POST", headers: new Headers(headers), body });
    let response = await post();
    if (id === 1 && [400, 404, 405].includes(response.status)) {
      void response.body?.cancel().catch(() => {});
      const getHeaders = new Headers(headers);
      getHeaders.set("Accept", "text/event-stream");
      getHeaders.delete("Content-Type");
      const connection = await fetch(endpoint, { ...options, method: "GET", headers: getHeaders });
      check(
        connection.ok && connection.headers.get("content-type")?.startsWith("text/event-stream"),
      );
      legacy = events(connection);
      const first = await legacy.next();
      check(!first.done && first.value.type === "endpoint");
      const target = new URL(first.value.data, endpoint);
      check(
        target.origin === new URL(endpoint).origin &&
          !target.username &&
          !target.password &&
          /^https?:$/.test(target.protocol),
      );
      endpoint = target.href;
      response = await post();
    }
    check(response.ok);
    if (!id || legacy) {
      void response.body?.cancel().catch(() => {});
      return id && legacy ? readMessage(legacy, id) : {};
    }
    const session = response.headers.get("Mcp-Session-Id");
    if (id === 1 && session) headers.set("Mcp-Session-Id", session);
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type === "text/event-stream") {
      const stream = events(response);
      try {
        return await readMessage(stream, id);
      } finally {
        await stream.return(undefined);
      }
    }
    check(type === "application/json");
    let json = "";
    for await (const chunk of chunks(response)) json += chunk;
    return resultOf(JSON.parse(json), id);
  }
  try {
    const init = await send("initialize", {
      protocolVersion: versions[0],
      capabilities: {},
      clientInfo: { name: "Gloss", version: "1" },
    });
    const version = init["protocolVersion"];
    check(typeof version === "string" && versions.includes(version));
    const caps = init["capabilities"];
    check(caps && typeof caps === "object" && "tools" in caps && caps.tools);
    if (!legacy) headers.set("MCP-Protocol-Version", version);
    await send("notifications/initialized", {});
    let cursor: unknown;
    for (let page = 0; ; page++) {
      check(page < 10);
      const list = await send("tools/list", { cursor });
      const tools = list["tools"];
      check(Array.isArray(tools));
      if (tools.some((tool) => tool?.name === call.name)) break;
      cursor = list["nextCursor"];
      check(typeof cursor === "string" && cursor);
    }
    const result = await send("tools/call", call);
    const content = result["content"];
    check(!result["isError"] && Array.isArray(content));
    const text = content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n")
      .trim();
    check(text);
    const token = config.headerValue.trim().replace(/^[A-Za-z][A-Za-z0-9._-]*\s+/, "");
    check(!token || !text.includes(token));
    return text;
  } finally {
    await legacy?.return(undefined);
  }
}

export async function tryWebMcp(call: WebCall, signal?: AbortSignal): Promise<string | Fallback> {
  if (signal?.aborted) throw new Error("已取消");
  const config = getWebMcpConfig();
  if (!config.url) return { fallback: "configured" };
  if (!config.enabled) return { fallback: "free" };
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  const timer = setTimeout(abort, 15000);
  signal?.addEventListener("abort", abort, { once: true });
  let result: string | undefined;
  try {
    result = await invoke(config, call, ctrl.signal);
  } catch {
    // 协议和网络异常可能携带认证信息，只向调用者返回免费回退指令。
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    ctrl.abort();
  }
  if (signal?.aborted) throw new Error("已取消");
  return result ?? { fallback: "free" };
}
