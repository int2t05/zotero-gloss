import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildProcessItems,
  groupTurns,
  shouldShowWaiting,
  splitAssistantTurn,
} from "../src/web/turn-groups.ts";
import {
  LEVEL_LABELS,
  LEVEL_ORDER,
  THINKING_MENU_LABELS,
  THINKING_SHORT_LABELS,
} from "../src/shared/thinking-levels.ts";
import { computeResizeRect } from "../src/core/platform/ui/pointer-drag.ts";

describe("turn-groups", () => {
  it("groups user and assistant messages and skips toolResult", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "Q1" }] },
      { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read" }] },
      { role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }] },
      { role: "assistant", content: [{ type: "text", text: "A1" }] },
      { role: "user", content: [{ type: "text", text: "Q2" }] },
    ];
    const streaming = { role: "assistant", content: [{ type: "text", text: "A2..." }] };
    const turns = groupTurns(messages, streaming);
    assert.equal(turns.length, 2);
    assert.ok(turns[0] !== undefined && turns[1] !== undefined);
    assert.equal(turns[0].assistants.length, 2);
    assert.equal(turns[1].assistants.length, 1);
    assert.equal(turns[1].assistants[0], streaming);
  });

  it("creates a userless leading turn if assistants appear first", () => {
    const turns = groupTurns(
      [{ role: "assistant", content: [{ type: "text", text: "hello" }] }],
      null,
    );
    assert.equal(turns.length, 1);
    assert.ok(turns[0] !== undefined);
    assert.equal(turns[0].user, null);
    assert.equal(turns[0].assistants.length, 1);
  });

  it("splits assistant turn into process block and final reply", () => {
    const toolMsg = { role: "assistant", content: [{ type: "toolCall", id: "t1" }] };
    const finalMsg = { role: "assistant", content: [{ type: "text", text: "done" }] };
    const done = splitAssistantTurn([toolMsg, finalMsg], null);
    assert.deepEqual(done.process, [toolMsg]);
    assert.deepEqual(done.rest, [finalMsg]);
    assert.equal(done.finalMsg, finalMsg);

    // 流式尾消息尚无正文时保留在 process 区，避免渲染空白回答块
    const liveThinking = { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }] };
    const streamingSplit = splitAssistantTurn([toolMsg, liveThinking], liveThinking);
    assert.deepEqual(streamingSplit.process, [toolMsg, liveThinking]);
    assert.deepEqual(streamingSplit.rest, []);
  });

  it("builds process items keeping live empty thinking but dropping stale empty text/thinking", () => {
    const liveMsg = {
      role: "assistant",
      content: [
        { type: "text", text: "   " },
        { type: "thinking", thinking: "" },
      ],
    };
    const items = buildProcessItems(
      [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "  " },
            { type: "toolCall", id: "call1", name: "search" },
            { type: "text", text: "searching..." },
          ],
        },
        liveMsg,
      ],
      liveMsg,
    );
    assert.deepEqual(
      items.map((x) => x.kind),
      ["tool", "text", "thinking"],
    );
    assert.ok(items[2] !== undefined);
    assert.equal(items[2].live, true);
    assert.equal(items[2].lastPart, true);
  });

  it("computes waiting indicator accurately", () => {
    assert.equal(shouldShowWaiting(false, null, [], new Set()), false);
    assert.equal(shouldShowWaiting(true, { role: "assistant" }, [], new Set()), false);
    assert.equal(shouldShowWaiting(true, null, [{ role: "user" }], new Set()), true);
    assert.equal(
      shouldShowWaiting(
        true,
        null,
        [{ role: "assistant", content: [{ type: "toolCall", id: "t1" }] }],
        new Set(),
      ),
      false,
    );
    assert.equal(
      shouldShowWaiting(
        true,
        null,
        [{ role: "assistant", content: [{ type: "text", text: "hi" }] }],
        new Set(["t1"]),
      ),
      false,
    );
    assert.equal(
      shouldShowWaiting(
        true,
        null,
        [{ role: "assistant", content: [{ type: "text", text: "hi" }] }],
        new Set(),
      ),
      true,
    );
  });
});

describe("thinking-levels & pointer-drag", () => {
  it("exports unified thinking label maps covering every LEVEL_ORDER entry", () => {
    for (const lvl of LEVEL_ORDER) {
      assert.ok(LEVEL_LABELS[lvl], `missing LEVEL_LABELS entry for ${lvl}`);
      assert.ok(THINKING_SHORT_LABELS[lvl], `missing THINKING_SHORT_LABELS entry for ${lvl}`);
      assert.ok(THINKING_MENU_LABELS[lvl], `missing THINKING_MENU_LABELS entry for ${lvl}`);
    }
    assert.equal(LEVEL_LABELS["off"], "关闭思考");
    assert.equal(THINKING_SHORT_LABELS["off"], "关闭");
    assert.equal(THINKING_MENU_LABELS["off"], "关闭");
    assert.equal(LEVEL_LABELS["medium"], "中");
    assert.equal(THINKING_SHORT_LABELS["medium"], "中");
    assert.equal(THINKING_MENU_LABELS["medium"], "中（默认）");
  });

  it("computes 8-way resize rect with minimum clamps", () => {
    const start = { l: 100, t: 100, w: 400, h: 300 };
    assert.deepEqual(computeResizeRect(start, "se", 50, -20, 300, 200), {
      l: 100,
      t: 100,
      w: 450,
      h: 280,
    });
    assert.deepEqual(computeResizeRect(start, "nw", 200, 200, 300, 200), {
      l: 200,
      t: 200,
      w: 300,
      h: 200,
    });
  });
});
