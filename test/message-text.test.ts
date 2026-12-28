import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { messageText } from "../src/shared/message-text.ts";

describe("messageText", () => {
  it("handles undefined and string content", () => {
    assert.equal(messageText(undefined), "");
    assert.equal(messageText({}), "");
    assert.equal(messageText({ content: "你好世界" }), "你好世界");
  });

  it("joins text blocks with newlines while skipping non-text blocks and missing text", () => {
    assert.equal(
      messageText({
        content: [
          { type: "text", text: "第一段" },
          { type: "image" },
          { type: "thinking", text: "不应拼接" },
          { type: "text" },
          { type: "text", text: "第二段" },
        ],
      }),
      "第一段\n第二段",
    );
  });
});
