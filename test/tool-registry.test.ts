import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Tool, ToolContext } from "../src/core/integrations/common.ts";
import { TOOL_ICONS, TOOL_LABELS } from "../src/web/components/tool-meta.ts";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

function mockHost(t: import("node:test").TestContext) {
  const access: {
    writeTools: string;
    turbo: boolean;
    localToolsEnabled?: boolean;
    localToolRoots?: string;
  } = { writeTools: "", turbo: false };
  const Endpoints: Record<
    string,
    new () => { init(req: unknown): Promise<[number, unknown, string]> }
  > = {};
  const host = {
    Prefs: { get: (key: string) => Reflect.get(access, key.replace(/^extensions\.gloss\./, "")) },
    Server: { Endpoints },
  };
  for (const [key, value] of Object.entries({ Zotero: host, __PLUGIN_VERSION__: "test" })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Reflect.set(globalThis, key, value);
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return { host, access, Endpoints };
}

const { buildTools, localTools }: typeof import("../src/core/integrations/index.ts") =
  await bundleAndImport(
    "src/core/integrations/index.ts",
    new Map([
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
  it("默认只暴露按原顺序排列的内置工具", (t) => {
    mockHost(t);
    const tools = buildTools(context("A"));
    assert.deepEqual(
      tools.map((tool) => tool.name),
      defaults,
    );
  });

  it("按注册顺序追加增强工具，未知工具禁止执行", async (t) => {
    mockHost(t);
    const tools = buildTools(context("A"), [sessionToolset("first"), sessionToolset("second")]);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      [...defaults, "first", "second"],
    );
    const second = tools.find((tool) => tool.name === "second");
    assert.ok(second);
    await assert.rejects(second.execute("call", {}), /未授权/);
  });

  it("已有工具每次执行检查写权限，Turbo 不覆盖未知工具，关闭后恢复勾选", async (t) => {
    const { access } = mockHost(t);
    const tools = buildTools(context("A"), ["read", "edit", "bash", "unknown"].map(sessionToolset));
    const run = (name: string) => {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool);
      return tool.execute("id", {});
    };
    const allowed = async (name: string) =>
      assert.deepEqual((await run(name)).content, [{ type: "text", text: "A" }]);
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
  });

  it("共享附件即使开启 Turbo 也拒绝写工具", async (t) => {
    const { access } = mockHost(t);
    access.turbo = true;
    const tools = buildTools({ ...context("S"), sharedAttachmentID: 42 }, [sessionToolset("edit")]);
    const write = tools.find((tool) => tool.name === "edit");
    assert.ok(write);
    await assert.rejects(write.execute("id", {}), /未授权/);
  });

  it("同一个 MCP run 在撤权后拒绝下一次调用", async (t) => {
    const { access, Endpoints } = mockHost(t);
    const bridge: typeof import("../src/core/runtime/mcp/bridge.ts") = await bundleAndImport(
      "src/core/runtime/mcp/bridge.ts",
    );
    bridge.registerMcpEndpoint();
    try {
      access.writeTools = "edit";
      const run = bridge.openRun({ tools: buildTools(context("A"), [sessionToolset("edit")]) });
      t.after(() => run.close());
      const Endpoint = Endpoints["/gloss/mcp/:token"];
      assert.ok(Endpoint);
      const endpoint = new Endpoint();
      async function call(id: number) {
        const [status, , body] = await endpoint.init({
          method: "POST",
          pathParams: { token: run.token },
          data: {
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: "edit", arguments: {} },
          },
        });
        assert.equal(status, 200);
        return JSON.parse(body).result;
      }
      assert.deepEqual((await call(1)).content, [{ type: "text", text: "A" }]);
      access.writeTools = "";
      const denied = await call(2);
      assert.equal(denied.isError, true);
      assert.match(denied.content[0].text, /未授权/);
    } finally {
      bridge.unregisterMcpEndpoint();
    }
  });

  it("同一工厂绑定各自会话，未注册的会话不继承增强工具", async (t) => {
    mockHost(t);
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

  it("拒绝与内置工具重名的增强工具", (t) => {
    mockHost(t);
    assert.throws(() => buildTools(context("A"), [sessionToolset("web_search")]));
  });

  it("拒绝不同增强工具集中的重名工具", (t) => {
    mockHost(t);
    const extras = [sessionToolset("duplicate"), sessionToolset("duplicate")];
    assert.throws(() => buildTools(context("A"), extras));
  });

  it("TOOL_LABELS 与 TOOL_ICONS 覆盖 buildTools 全部 22 个工具（含本机工具）", (t) => {
    const { access } = mockHost(t);
    access.localToolsEnabled = true;
    access.localToolRoots = "/work";
    const fakeServices = { appinfo: { OS: "Linux" } };
    const fakeComponents = {
      classes: {
        "@mozilla.org/file/local;1": {
          createInstance: () => ({
            initWithPath() {},
            isExecutable: () => true,
            isSymlink: () => false,
            isDirectory: () => true,
            isFile: () => false,
            isSpecial: () => false,
            exists: () => true,
          }),
        },
      },
      interfaces: { nsIFile: {} },
      results: { NS_ERROR_FILE_NOT_FOUND: 1 },
    };
    for (const [key, value] of Object.entries({
      Services: fakeServices,
      Components: fakeComponents,
    })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      Reflect.set(globalThis, key, value);
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
    const tools = buildTools(context("A"), [localTools]);
    assert.equal(tools.length, 22);
    const missingLabels = tools
      .filter((item) => !TOOL_LABELS[item.name]?.trim())
      .map((item) => item.name);
    const missingIcons = tools
      .filter((item) => !TOOL_ICONS[item.name]?.trim())
      .map((item) => item.name);
    assert.deepEqual(missingLabels, []);
    assert.deepEqual(missingIcons, []);
  });
});
it("安全变更默认拒写，单独授权不允许直接删除，撤权对已有实例立即生效", async (t) => {
  const { host, access } = mockHost(t);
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
  Object.assign(host, {
    Items: {
      getByLibraryAndKey: (_: number, key: string) => (key === "PAPER001" ? paper : annotation),
    },
  });
  const run = () =>
    change.execute("id", { changes: [{ action: "update", key: "A", color: "#123456" }] });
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
});
