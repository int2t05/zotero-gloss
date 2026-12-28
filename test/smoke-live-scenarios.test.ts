import type { OutlineState } from "../src/core/outline/outline";
import assert from "node:assert/strict";
import { it } from "node:test";
import { runInZotero, hasPageTwo, type SmokeMessage } from "../scripts/smoke-live-scenarios.mjs";

const item = {
  parentID: 1,
  attachmentID: 2,
  libraryID: 3,
  itemKey: "parent",
  attachmentKey: "attachment",
};
function makeHost(title = "Gloss Smoke Test Paper") {
  return {
    Promise: {
      delay: async () => {
        throw new Error("unexpected wait");
      },
    },
    Items: {
      get(id: number) {
        const fields = {
          libraryID: item.libraryID,
          getField: () => title,
          getNotes: () => [],
          getAnnotations: () => [],
        };
        if (id === item.parentID) return { ...fields, key: item.itemKey };
        if (id === item.attachmentID)
          return { ...fields, key: item.attachmentKey, parentID: item.parentID };
        return undefined;
      },
    },
  };
}

function runtimeDefaults() {
  return { memory: { add() {} }, isStreaming: false, abort() {}, persistChain: Promise.resolve() };
}

it("真实推理仅开放样例只读工具，异常时恢复设置、移除会话且不透传错误", async () => {
  const calls: string[] = [];
  const draft = { model: "original" };
  const settings = { ...draft };
  const state = {
    messages: [],
    tools: ["paper_read", "write", "paper_image", "web_search"].map((name) => ({
      name,
      execute() {},
    })),
  };
  const rt = {
    agent: { state },
    ...runtimeDefaults(),
    send() {
      calls.push(...state.tools.map((t) => t.name));
      throw new Error("private");
    },
  };
  const addon = {
    getSettings: () => draft,
    saveSettings: (patch: object) => Object.assign(settings, patch),
    sessions: {
      create: (_ref: unknown, options?: { activate?: boolean }) => {
        assert.equal(options?.activate, false);
        return { id: "test" };
      },
      rename: () => {},
      open: () => rt,
      remove: () => calls.push("removed"),
    },
  };
  const host = makeHost();
  const result = await runInZotero(addon, host, "agent", item, { model: "test" });
  assert.equal(result.code, "LIVE_AGENT");
  assert.deepEqual(calls, ["paper_read", "removed"]);
  assert.equal(settings.model, "original");
  assert.ok(!JSON.stringify(result).includes("private"));
});

it("预置脉络不能代替真实刷新和缓存回读", async () => {
  const stale = {
    status: "ready" as const,
    outline: {
      version: 1 as const,
      kind: "research" as const,
      relations: [],
      oneLine: "Summary",
      created: 1,
      model: "test",
      sections: [],
    },
  };
  let forced = false;
  const outline = {
    states: new Map<string, OutlineState>(),
    changes: { emit() {} },
    cancel() {},
    state: () => stale,
    load: () => stale,
    generate: (_: unknown, force: boolean) => {
      forced = force;
    },
    clear: () => {},
  };
  const addon = { outline, getSettings: () => ({}), saveSettings: () => {} };
  const result = await runInZotero(addon, makeHost(), "outline", item, { model: "test" });
  assert.equal(forced, true);
  assert.equal(result.code, "LIVE_OUTLINE_CONTENT");
});

it("引用必须指向第 2 页，不能误收第 20 页", async () => {
  assert.ok(hasPageTwo("结论 [Page 2]"));
  assert.ok(hasPageTwo("第 2 页"));
  assert.equal(hasPageTwo("Page 20"), false);
  assert.equal(hasPageTwo("p21"), false);
});

const paper = { id: "demo", title: "Demo", pages: 5, question: "What happened?" };
async function ask(real: boolean, search = false) {
  const questions: string[] = [];
  const messages: SmokeMessage[] = [];
  const rt = {
    agent: { state: { tools: [], messages } },
    ...runtimeDefaults(),
    send(question: string) {
      questions.push(question);
      const turn = questions.length;
      const quote =
        turn === 3
          ? "Our smoke test verifies toolbar injection, chat iframe mounting, and outline nodes."
          : "All core UI surfaces render cleanly inside an isolated Zotero profile.";
      const content = [
        { type: "text" as const, text: real ? "Answer" : quote + " [Page 2] marker" },
      ];
      if (!real && (turn === 1 || (turn === 3 && search))) {
        messages.push(
          {
            role: "assistant",
            content: [
              { type: "toolCall", id: "1", name: turn === 1 ? "paper_read" : "paper_search" },
            ],
          },
          { role: "toolResult", toolCallId: "1", content },
        );
      }
      messages.push({ role: "assistant", stopReason: "stop", content });
    },
  };
  const addon = {
    getSettings: () => ({}),
    saveSettings: () => {},
    sessions: { create: () => ({ id: "x" }), rename: () => {}, open: () => rt, remove: () => {} },
  };
  const host = makeHost(real ? paper.title : "Gloss Smoke Test Paper");
  const result = await runInZotero(
    addon,
    host,
    "agent",
    real ? { ...item, paper } : item,
    {},
    "marker",
  );
  return { questions, code: result.code };
}

it("真实论文只问指定问题，答案交由离线评分", async () => {
  assert.deepEqual(await ask(true), { questions: [paper.question], code: null });
});

it("合成论文第三轮必须通过检索找到方法原文", async () => {
  assert.equal((await ask(false)).code, "LIVE_EVIDENCE");
  const result = await ask(false, true);
  assert.equal(result.code, null);
  assert.match(result.questions[2] ?? "", /paper_search/);
});

it("真实脉络允许末页锚点，拒绝越界", async () => {
  const host = makeHost(paper.title);
  for (const page of [5, 6]) {
    const state = () => ({
      status: "ready" as const,
      outline: {
        version: 1 as const,
        kind: "research" as const,
        relations: [],
        created: Date.now(),
        model: "test",
        oneLine: "Summary",
        sections: [
          {
            id: "1",
            key: "results",
            title: "Results",
            summary: "OK",
            anchors: [{ page }],
            children: [],
          },
        ],
      },
    });
    const states = new Map<string, OutlineState>();
    const key = `${item.libraryID}/${item.attachmentKey}`;
    let cache: OutlineState = { status: "idle" };
    let loaded = false;
    const outline = {
      states,
      changes: { emit() {} },
      cancel() {},
      generate: () => {
        const ready = state();
        states.set(key, ready);
        cache = structuredClone(ready);
      },
      state: (): OutlineState => states.get(key) ?? { status: "idle" },
      load: () => {
        assert.equal(states.has(key), false);
        loaded = true;
        return cache;
      },
      clear: () => states.delete(key),
    };
    const addon = { outline, getSettings: () => ({}), saveSettings: () => {} };
    const result = await runInZotero(addon, host, "outline", { ...item, paper }, { model: "test" });
    assert.equal(loaded, page === 5);
    assert.equal(result.code, page === 5 ? null : "LIVE_OUTLINE_CONTENT");
  }
});
