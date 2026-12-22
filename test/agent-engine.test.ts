import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractEngineSnapshot, filterVisibleMessages } from "../src/core/agents/engine-types.ts";

describe("engine-types helpers", () => {
  it("extracts snapshot fields cleanly from engine state", () => {
    const snap = extractEngineSnapshot({
      systemPrompt: "sys",
      model: { id: "deepseek-flash" },
      thinkingLevel: "high",
      tools: [],
      messages: [],
      isStreaming: true,
      streamingMessage: { role: "assistant", content: [] },
      pendingToolCalls: new Set(["call-1", "call-2"]),
    });
    assert.deepEqual(snap, {
      isStreaming: true,
      hasStreamingMessage: true,
      pendingTools: ["call-1", "call-2"],
      modelId: "deepseek-flash",
      thinkingLevel: "high",
    });
  });

  it("hides streamingMessage when not streaming", () => {
    const snap = extractEngineSnapshot({
      systemPrompt: "",
      model: undefined,
      thinkingLevel: "",
      tools: [],
      messages: [],
      isStreaming: false,
      streamingMessage: { role: "assistant" },
      pendingToolCalls: new Set(),
    });
    assert.equal(snap.hasStreamingMessage, false);
    assert.equal(snap.modelId, "");
  });

  it("filters out system messages", () => {
    const out = filterVisibleMessages([
      { role: "system", content: "s" },
      { role: "user", content: "u" },
      { role: "assistant", content: "a" },
    ]);
    assert.equal(out.length, 2);
    assert.deepEqual(out.map((m) => m.role), ["user", "assistant"]);
  });
});
