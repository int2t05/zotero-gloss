import assert from "node:assert/strict";
import { it } from "node:test";
const modulePath = "../scripts/smoke-live-scenarios.mjs";
const { runInZotero } = await import(modulePath);

it("真实推理仅开放样例只读工具，异常时恢复设置、移除会话且不透传错误", async () => {
  const calls: string[] = [];
  const draft = { model: "original" };
  const settings = { ...draft };
  const state = {
    messages: [],
    tools: ["paper_read", "write", "paper_image", "web_search"].map((name) => ({ name })),
  };
  const rt = {
    agent: { state },
    memory: {},
    send() {
      calls.push(...state.tools.map((t) => t.name));
      throw new Error("private");
    },
  };
  const addon = {
    getSettings: () => draft,
    saveSettings: (patch: object) => Object.assign(settings, patch),
    sessions: {
      create: () => ({ id: "test" }),
      rename: () => {},
      open: () => rt,
      remove: () => calls.push("removed"),
    },
  };
  const host = {
    Items: {
      get: () => ({
        getField: () => "Gloss Smoke Test Paper",
        getNotes: () => [],
        getAnnotations: () => [],
      }),
    },
  };
  const result = await runInZotero(addon, host, "agent", {}, { model: "test" });
  assert.equal(result.code, "LIVE_AGENT");
  assert.deepEqual(calls, ["paper_read", "removed"]);
  assert.equal(settings.model, "original");
  assert.ok(!JSON.stringify(result).includes("private"));
});

it("预置脉络不能代替真实刷新和缓存回读", async () => {
  const stale = { status: "ready", outline: { created: 1, model: "test", sections: [] } };
  let forced = false;
  const outline = {
    states: new Map(),
    state: () => stale,
    generate: (_: unknown, force: boolean) => {
      forced = force;
    },
    clear: () => {},
  };
  const addon = { outline, getSettings: () => ({}), saveSettings: () => {} };
  const result = await runInZotero(
    addon,
    { Items: { get: () => ({ getField: () => "Gloss Smoke Test Paper" }) } },
    "outline",
    {},
    { model: "test" },
  );
  assert.equal(forced, true);
  assert.equal(result.code, "LIVE_OUTLINE_CONTENT");
});

it("引用必须指向第 2 页，不能误收第 20 页", async () => {
  const { hasPageTwo } = await import(modulePath);
  assert.ok(hasPageTwo("结论 [Page 2]"));
  assert.ok(hasPageTwo("第 2 页"));
  assert.equal(hasPageTwo("Page 20"), false);
  assert.equal(hasPageTwo("p21"), false);
});

const paper = { id: "demo", title: "Demo", pages: 5, question: "What happened?" };
async function ask(real: boolean, search = false) {
  const questions: string[] = [];
  const messages: object[] = [];
  const rt = {
    agent: { state: { tools: [], messages } },
    memory: {},
    send(question: string) {
      questions.push(question);
      const turn = questions.length;
      const quote =
        turn === 3
          ? "Our smoke test verifies toolbar injection, chat iframe mounting, and outline nodes."
          : "All core UI surfaces render cleanly inside an isolated Zotero profile.";
      const content = [{ type: "text", text: real ? "Answer" : quote + " [Page 2] marker" }];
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
  const host = {
    Items: {
      get: () => ({
        getField: () => (real ? paper.title : "Gloss Smoke Test Paper"),
        getNotes: () => [],
        getAnnotations: () => [],
      }),
    },
  };
  const result = await runInZotero(addon, host, "agent", real ? { paper } : {}, {}, "marker");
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
  const host = { Items: { get: () => ({ getField: () => paper.title }) } };
  for (const page of [5, 6]) {
    const state = () => ({
      status: "ready",
      outline: {
        created: Date.now(),
        model: "test",
        oneLine: "Summary",
        sections: [{ title: "Results", summary: "OK", anchors: [{ page }], children: [] }],
      },
    });
    const ready = state();
    const outline = {
      states: new Map(),
      generate: () => Object.assign(ready, state()),
      state: () => ready,
      load: () => ready,
      clear: () => {},
    };
    const addon = { outline, getSettings: () => ({}), saveSettings: () => {} };
    const result = await runInZotero(addon, host, "outline", { paper }, { model: "test" });
    assert.equal(result.code, page === 5 ? null : "LIVE_OUTLINE_CONTENT");
  }
});
