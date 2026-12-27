import { bundleAndImport } from "./helpers/stub-bundle.ts";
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

it("过程区混合工具调用与多段正文时按消息显示一次复制", async () => {
  const { MessageList } = await bundleAndImport(
    "src/web/components.tsx",
    new Map([
      [
        "preact/jsx-runtime",
        `export const Fragment="fragment";
 export const jsx=(type,props)=>typeof type==="function"?type(props):[props.children].flat(Infinity).join("");
 export const jsxs=jsx;`,
      ],
      [
        "preact/hooks",
        "export const useState=v=>[v===false?true:v],useRef=()=>({}),useEffect=()=>{},useLayoutEffect=()=>{};",
      ],
      ["./ui", "export const Button=p=>p.children,Icon=()=>'',Notice=()=>'';"],
      ["./markdown", "export const Markdown=p=>p.text;"],
      ["./components/Composer", "export const Composer=()=>null;"],
    ]),
    { jsx: true },
  );
  const output = MessageList({
    messages: [
      {
        role: "assistant",
        content: [
          { type: "text", text: "第一段" },
          { type: "toolCall", id: "a", name: "search", arguments: {} },
          { type: "text", text: "第二段" },
        ],
      },
    ],
    streaming: null,
    pendingTools: [],
    isStreaming: false,
  });
  assert.match(output, /第一段.*第二段复制/);
  assert.equal(output.split("复制").length, 2);
});
