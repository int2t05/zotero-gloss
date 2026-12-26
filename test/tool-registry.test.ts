import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Tool, ToolContext } from "../src/core/integrations/common.ts";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

const access = { writeTools: "", turbo: false };
Object.assign(globalThis, { access });
const { buildTools }: typeof import("../src/core/integrations/index.ts") = await bundleAndImport(
  "src/core/integrations/index.ts",
  new Map([
    [
      "../platform/config",
      "export const getWebMcpConfig=()=>({}); export const getSettings = () => ({ searchEngine: 'bing', ...globalThis.access });",
    ],
    [
      "../../platform/config",
      "export const getWebMcpConfig=()=>({}); export const getSettings = () => ({ searchEngine: 'bing', ...globalThis.access });",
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

  it("按注册顺序追加增强工具，未知工具禁止执行", async () => {
    const tools = buildTools(context("A"), [sessionToolset("first"), sessionToolset("second")]);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      [...defaults, "first", "second"],
    );
    const second = tools.find((tool) => tool.name === "second");
    assert.ok(second);
    await assert.rejects(second.execute("call", {}), /未授权/);
  });

  it("已有工具每次执行检查写权限，Turbo 不覆盖未知工具，关闭后恢复勾选", async () => {
    const tools = buildTools(context("A"), ["read", "edit", "bash", "unknown"].map(sessionToolset));
    const run = (name: string) => {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool);
      return tool.execute("id", {});
    };
    const allowed = async (name: string) =>
      assert.deepEqual((await run(name)).content, [{ type: "text", text: "A" }]);
    try {
      await allowed("read");
      for (const name of [
        "edit",
        "bash",
        "memory_write",
        "create_highlight",
        "delete_annotation",
        "update_annotation_comment",
      ])
        await assert.rejects(run(name), /未授权/);
      access.writeTools = "edit,unknown";
      await allowed("edit");
      await assert.rejects(run("bash"), /未授权/);
      access.turbo = true;
      await allowed("bash");
      await assert.rejects(run("unknown"), /未授权/);
      await assert.rejects(run("memory_write"), /需用户明确/);
      access.turbo = false;
      await allowed("edit");
      await assert.rejects(run("bash"), /未授权/);
      access.writeTools = "";
      await assert.rejects(run("edit"), /未授权/);
    } finally {
      access.turbo = false;
      access.writeTools = "";
    }
  });

  it("同一工厂绑定各自会话，未注册的会话不继承增强工具", async () => {
    const extra = sessionToolset("read");
    const a = buildTools(context("A"), [extra]).find((tool) => tool.name === "read");
    const b = buildTools(context("B"), [extra]).find((tool) => tool.name === "read");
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
it("安全变更默认拒写，单独授权不允许直接删除，撤权对已有实例立即生效", async () => {
  const tools = buildTools(context("P"));
  const change = tools.find((t) => t.name === "change_annotations");
  const remove = tools.find((t) => t.name === "delete_annotation");
  assert.ok(change && remove);
  let saves = 0;
  const paper = { id: 1, libraryID: 1, isAttachment: () => false };
  const annotation = {
    key: "A",
    libraryID: 1,
    parentItem: { parentID: 1 },
    isAnnotation: () => true,
    isEditable: () => true,
    getTags: () => [],
    async saveTx() {
      saves++;
      return true;
    },
  };
  const previous = Reflect.get(globalThis, "Zotero");
  Reflect.set(globalThis, "Zotero", {
    Items: {
      getByLibraryAndKey: (_: number, key: string) => (key === "PAPER001" ? paper : annotation),
    },
  });
  const run = () =>
    change.execute("id", { changes: [{ action: "update", key: "A", color: "#123456" }] });
  try {
    await assert.rejects(run(), /未授权/);
    access.writeTools = "change_annotations";
    await run();
    assert.equal(saves, 1);
    await assert.rejects(remove.execute("id", { annotation_key: "A" }), /未授权/);
    access.writeTools = "";
    await assert.rejects(run(), /未授权/);
    access.turbo = true;
    await run();
    assert.equal(saves, 2);
    access.turbo = false;
    await assert.rejects(run(), /未授权/);
    assert.equal(saves, 2);
  } finally {
    access.writeTools = "";
    access.turbo = false;
    if (previous === undefined) Reflect.deleteProperty(globalThis, "Zotero");
    else Reflect.set(globalThis, "Zotero", previous);
  }
});
