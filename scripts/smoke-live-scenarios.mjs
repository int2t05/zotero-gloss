import { randomUUID } from "node:crypto";
import { readTools, withLiveRelay } from "./smoke-live-relay.mjs";

export function hasPageTwo(answer) {
  return /(?:第\s*2\s*页|页码[：:\s]*2(?!\d)|\bp(?:age)?[.：:\s]*2(?!\d)|\[2\])/i.test(answer);
}

// 整个函数序列化到隔离的 Zotero，不能引用 Node 闭包。
export async function runInZotero(
  addon,
  host,
  stage,
  item,
  patch,
  marker,
  allowed = readTools,
  checkPage = hasPageTwo,
) {
  const events = [];
  const attachment = host.Items?.get(item.attachmentID);
  const parent = host.Items?.get(item.parentID);
  if (
    !attachment ||
    !parent ||
    parent.getField("title") !== (item.paper?.title ?? "Gloss Smoke Test Paper") ||
    parent.key !== item.itemKey ||
    attachment.key !== item.attachmentKey ||
    attachment.parentID !== item.parentID ||
    parent.libraryID !== item.libraryID ||
    attachment.libraryID !== item.libraryID
  )
    return { events, code: "LIVE_FIXTURE" };
  const started = Date.now();
  const draft = addon.getSettings("draft");
  const restore = Object.fromEntries(Object.keys(patch).map((k) => [k, draft[k]]));
  const ref = { libraryID: item.libraryID, itemKey: item.itemKey };
  const wait = async (busy) => {
    while (busy()) {
      if (Date.now() - started > 180000) return false;
      await host.Promise.delay(100);
    }
    return true;
  };
  async function agent() {
    const { id } = await addon.sessions.create(ref, { activate: false });
    let rt;
    try {
      await addon.sessions.rename(id, "Gloss live smoke");
      rt = await addon.sessions.open(id);
      // 仅对本次临时实例关闭跨轮记忆提炼。
      rt.memory.add = () => {};
      const state = rt.agent.state;

      state.tools = state.tools
        .filter((t) => allowed.includes(t.name))
        .map((t) => ({
          ...t,
          execute: (call, args, ...rest) => {
            if (args.item_key && ![item.itemKey, item.attachmentKey].includes(args.item_key))
              throw new Error("仅可读取样例");
            return t.execute(call, args, ...rest);
          },
        }));
      const snapshot = () =>
        JSON.stringify([
          host.Items.get(item.parentID).getNotes(),
          host.Items.get(item.attachmentID)
            .getAnnotations()
            .map((a) => a.key),
        ]);
      const before = snapshot();
      const questions = item.paper
        ? [item.paper.question]
        : [
            "请务必先调用 paper_read 读取当前 PDF 第 2 页，然后仅逐字引用 Conclusion 下的完整英文句子并在末尾标明物理页码（格式 [Page N]）。记住本轮代号 " +
              marker +
              "，本轮不要输出代号。",
            "不要调用工具。请复述上一轮用户给出的代号，随后重复上一轮引用的完整英文原句。",
            "请调用 paper_search 检索 toolbar injection，逐字引用包含该短语的完整英文句子并在末尾标明物理页码（格式 [Page N]）。",
          ];
      for (const [index, question] of questions.entries()) {
        const offset = state.messages.length;
        await rt.send(question, [], item.attachmentID);
        if (!(await wait(() => rt.isStreaming))) return "LIVE_AGENT_TIMEOUT";
        const messages = state.messages.slice(offset);
        const text = (m) =>
          m.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("");
        const calls = messages
          .filter((m) => m.role === "assistant")
          .flatMap((m) => m.content.filter((c) => c.type === "toolCall"));
        const results = messages.filter((m) => m.role === "toolResult");
        const evidence = (s) =>
          /All core UI surfaces render cleanly inside an isolated Zotero profile/i.test(
            s.replace(/\s+/g, " "),
          );
        const method = (s) =>
          /Our smoke test verifies toolbar injection, chat iframe mounting, and outline nodes/i.test(
            s.replace(/\s+/g, " "),
          );
        let searched = false;
        let read = false;
        for (const call of calls) {
          const result = results.find((m) => m.toolCallId === call.id);
          const ok = result && !result.isError;
          const body = ok ? text(result) : "";
          if (!ok) return "LIVE_TOOL_RESULT";
          if (!allowed.includes(call.name)) return "LIVE_TOOL_DENIED";
          if (call.name === "paper_search" && method(body)) searched = true;
          if (call.name === "paper_read" && evidence(body)) read = true;
        }
        const final = messages.at(-1);
        if (final?.role !== "assistant" || final.stopReason !== "stop")
          return "LIVE_AGENT_RESPONSE";
        const answer = text(final);

        if (snapshot() !== before) return "LIVE_WRITE";
        if (item.paper) continue;
        if (index === 2 && (!searched || !method(answer) || !checkPage(answer)))
          return "LIVE_EVIDENCE";
        if (index === 0 && (!read || !evidence(answer) || !checkPage(answer)))
          return "LIVE_EVIDENCE";
        if (index === 1 && (calls.length || !answer.includes(marker) || !evidence(answer)))
          return "LIVE_CONTEXT";
      }
    } finally {
      if (rt?.isStreaming) rt.abort();
      await rt?.persistChain;
      await addon.sessions.remove(id);
    }
  }
  async function outline() {
    const service = addon.outline;
    ref.itemKey = item.attachmentKey;
    const key = ref.libraryID + "/" + ref.itemKey;
    const previous = service.states.get(key);
    try {
      service.generate(ref, true);
      if (!(await wait(() => service.state(ref).status === "loading"))) {
        service.cancel(ref);
        return "LIVE_OUTLINE_TIMEOUT";
      }
      const { status, outline } = service.state(ref);
      if (status !== "ready" || !outline) return "LIVE_OUTLINE_RESPONSE";
      if (
        outline.created < started ||
        outline.model !== patch.model ||
        !outline.oneLine?.trim() ||
        !outline.sections?.length
      )
        return "LIVE_OUTLINE_CONTENT";
      const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children)]);
      const nodes = flatten(outline.sections);
      const pages = nodes.flatMap((n) => n.anchors.map((a) => a.page));
      events.push({ type: "outline", outline });
      if (
        !nodes.some((n) => n.title.trim() && n.summary.trim()) ||
        !pages.length ||
        pages.some((p) => !Number.isInteger(p) || p < 1 || p > (item.paper?.pages ?? 2))
      )
        return "LIVE_OUTLINE_CONTENT";
      service.states.delete(key);
      const cached = await service.load(ref);
      if (cached.status !== "ready" || JSON.stringify(cached.outline) !== JSON.stringify(outline))
        return "LIVE_OUTLINE_CACHE";
    } finally {
      await service.clear(ref);
      if (previous) {
        service.states.set(key, previous);
        service.changes.emit({ key, state: previous });
      }
    }
  }
  try {
    addon.saveSettings(patch);
    const code = await (stage === "agent" ? agent() : outline());
    return { events, code: code || null };
  } catch {
    return { events, code: stage === "agent" ? "LIVE_AGENT" : "LIVE_OUTLINE" };
  } finally {
    addon.saveSettings(restore);
  }
}

async function run(ctx, stage) {
  return withLiveRelay(ctx, stage, async ({ baseUrl, apiKey, record }) => {
    const { model } = ctx.config;
    let code = "LIVE_HOST";
    try {
      if (
        /^(codex|agy|claude-code)(:|$)|[,\s]/.test(model) ||
        !/^http:\/\/127\.0\.0\.1:\d+\//.test(baseUrl + "/")
      )
        throw new Error();
      const patch = {
        model,
        extraModels: model,
        quickModel: model,
        outlineModel: model,
        baseUrl,
        apiKey,
        thinkingLevel: "off",
        outlineThinking: "off",
        writeTools: "",
        turbo: false,
        minerEnabled: false,
        minerAuto: false,
        localToolsEnabled: false,
      };
      const args = [stage, { ...ctx.createdItem, paper: ctx.paper }, patch, randomUUID(), readTools]
        .map((value) => JSON.stringify(value))
        .join(",");
      const result = await ctx.zoteroEval(
        `return await (${runInZotero})(addon,Zotero,${args},${hasPageTwo});`,
        195000,
      );
      for (const event of result.events) record(event);
      code = result.code;
    } catch {
      code = "LIVE_HOST";
    }

    if (code !== null) throw Object.assign(new Error("真实推理验收失败"), { code });
    return {
      detail:
        stage === "agent"
          ? ctx.paper
            ? "论文问答已完成，只读快照一致"
            : "只读检索、原文证据及跨轮上下文验证通过"
          : "脉络刷新、页码及持久缓存回读验证通过",
    };
  });
}
export const runLiveAgent = (ctx) => run(ctx, "agent");
export const runLiveOutline = (ctx) => run(ctx, "outline");
