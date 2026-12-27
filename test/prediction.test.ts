import { predictionInput } from "../src/core/sessions/prediction.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { schedulePrediction } from "../src/web/prediction.ts";

test("只携带文献标题摘要、近期对话文本和草稿", () => {
  const image = { type: "image", data: "secret" };
  const thinking = { type: "thinking", thinking: "secret" };
  const payload = predictionInput(
    { title: "标题", abstract: "摘要", url: "secret" },
    [
      { role: "user", content: [image, { type: "text", text: "问题" }] },
      { role: "assistant", content: [thinking, { type: "text", text: "回答" }] },
      { role: "toolResult", content: "secret" },
    ],
    "为什么",
  );
  assert.deepEqual(JSON.parse(payload), {
    title: "标题",
    abstract: "摘要",
    history: [
      { role: "user", text: "问题" },
      { role: "assistant", text: "回答" },
    ],
    prefix: "为什么",
  });
});

test("停顿 600ms 后预测，取消后丢弃晚到结果", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events: string[] = [];
  const start = (draft: string) =>
    schedulePrediction(
      draft,
      (prefix) => {
        events.push(prefix);
        return { result: Promise.resolve("后缀"), abort: () => events.push("abort") };
      },
      (s) => events.push(s),
    );
  start(" ");
  const cancel = start("初");
  t.mock.timers.tick(599);
  cancel();
  const stop = start("初稿");
  t.mock.timers.tick(599);
  assert.deepEqual(events, []);
  t.mock.timers.tick(1);
  stop();
  await Promise.resolve();
  assert.deepEqual(events, ["初稿", "abort"]);
});
