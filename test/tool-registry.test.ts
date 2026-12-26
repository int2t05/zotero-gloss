import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Tool, ToolContext } from "../src/core/integrations/common.ts";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

const { buildTools }: typeof import("../src/core/integrations/index.ts") = await bundleAndImport(
  "src/core/integrations/index.ts",
  new Map([
    [
      "../platform/config",
      "export const getWebMcpConfig=()=>({}); export const getSettings = () => ({ searchEngine: 'bing' });",
    ],
    [
      "../../platform/config",
      "export const getWebMcpConfig=()=>({}); export const getSettings = () => ({ searchEngine: 'bing' });",
    ],
    ["../runtime/llm", "module.exports = {};"],
    ["@earendil-works/pi-ai", "export const Type = new Proxy({}, { get: () => () => ({}) });"],
  ]),
);

const defaults = [
  "paper_overview",
  "paper_search",
  "paper_read",
  "view_page_image",
  "get_annotations",
  "search_annotations",
  "create_highlight",
  "update_annotation_comment",
  "delete_annotation",
  "change_annotations",
  "go_to_page",
  "library_search",
  "memory_read",
  "memory_write",
  "web_search",
  "web_fetch",
  "arxiv_search",
  "arxiv_read",
  "scholar_search",
];

function context(sessionId: string): ToolContext {
  return {
    paper: { libraryID: 1, itemKey: "PAPER001" },
    sessionId,
    lastUserText: () => "",
    currentModel: () => null,
    notify() {},
  };
}

function sessionToolset(name: string) {
  return (ctx: ToolContext): Tool[] => [
    {
      name,
      label: name,
      description: "返回当前会话 ID",
      parameters: { type: "object", properties: {} },
      async execute() {
        return { content: [{ type: "text", text: ctx.sessionId }], details: {} };
      },
    },
  ];
}

describe("buildTools", () => {
  it("默认只暴露按原顺序排列的内置工具", () => {
    const tools = buildTools(context("A"));
    assert.deepEqual(
      tools.map((tool) => tool.name),
      defaults,
    );
  });

  it("按注册顺序追加可执行的增强工具", async () => {
    const tools = buildTools(context("A"), [sessionToolset("first"), sessionToolset("second")]);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      [...defaults, "first", "second"],
    );
    const second = tools.find((tool) => tool.name === "second");
    assert.ok(second);
    assert.deepEqual((await second.execute("call", {})).content, [{ type: "text", text: "A" }]);
  });

  it("同一工厂绑定各自会话，未注册的会话不继承增强工具", async () => {
    const extra = sessionToolset("session_id");
    const a = buildTools(context("A"), [extra]).find((tool) => tool.name === "session_id");
    const b = buildTools(context("B"), [extra]).find((tool) => tool.name === "session_id");
    const plain = buildTools(context("C"));
    assert.ok(a && b);
    assert.deepEqual((await b.execute("b", {})).content, [{ type: "text", text: "B" }]);
    assert.deepEqual((await a.execute("a", {})).content, [{ type: "text", text: "A" }]);
    assert.deepEqual(
      plain.map((tool) => tool.name),
      defaults,
    );
  });

  it("拒绝与内置工具重名的增强工具", () => {
    assert.throws(() => buildTools(context("A"), [sessionToolset("web_search")]));
  });

  it("拒绝不同增强工具集中的重名工具", () => {
    const extras = [sessionToolset("duplicate"), sessionToolset("duplicate")];
    assert.throws(() => buildTools(context("A"), extras));
  });
});
