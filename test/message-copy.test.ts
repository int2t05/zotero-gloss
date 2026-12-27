import assert from "node:assert/strict";
import { it } from "node:test";
import { copyMessage } from "../src/web/components/tool-meta.ts";

it("复制 Markdown 原文，跳过推理、图片和工具调用", async () => {
  const copied: string[] = [];
  const writer = {
    async writeText(text: string) {
      copied.push(text);
    },
  };
  await copyMessage(
    {
      content: [
        { type: "text", text: "**A**\n" },
        { type: "thinking", thinking: "secret" },
        { type: "toolCall" },
        { type: "image" },
        { type: "text", text: "  B" },
      ],
    },
    writer,
  );
  await copyMessage({ content: "  user " }, writer);
  assert.deepEqual(copied, ["**A**\n  B", "  user "]);
});
