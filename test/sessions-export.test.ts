import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

test("Markdown 只导出可见消息，工具需显式开启", async () => {
  const { sessionToMarkdown, sessionsToMarkdown, sessionExportFileName } = await bundleAndImport(
    "src/core/sessions/export.ts",
  );
  const meta = {
    id: "s1",
    libraryID: 1,
    itemKey: "P",
    paperTitle: "",
    title: "",
    model: "",
    created: 0,
    updated: 1,
    messageCount: 0,
    // 故意附带已下线的遗留字段，验证导出绝不会泄漏旧版结论摘要。
    conclusion: "旧摘要",
  };
  const empty = { meta, messages: [] };
  const md = sessionToMarkdown(empty);
  assert.match(md, /^# 新会话/);
  assert.match(md, /1\/P/);
  assert.match(md, /未指定/);
  assert.match(md, /_（暂无对话内容）_/);
  assert.doesNotMatch(md, /旧摘要|结论/);
  const entry = {
    meta: { ...meta, title: "标题", messageCount: 4 },
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "问题" },
          { type: "image", data: "secret" },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "秘密" },
          { type: "toolCall", name: "lookup", arguments: { q: "参数", raw: "~~~" } },
          { type: "toolCall", name: "emptyArgs", arguments: undefined },
        ],
      },
      { role: "toolResult", toolName: "empty", content: [] },
      { role: "toolResult", toolName: "lookup", content: [{ type: "text", text: "结果" }] },
      { role: "assistant", content: [{ type: "text", text: "答案" }] },
    ],
  };
  const text = sessionToMarkdown(entry);
  assert.match(text, /## 用户\n\n问题[\s\S]*\[图片 ×1\][\s\S]*## 助手\n\n答案/);
  assert.match(text, /- 消息数：5/);
  assert.equal(text.match(/## 助手/g)?.length, 1);
  assert.doesNotMatch(text, /secret|秘密|lookup|参数|结果|emptyArgs/);
  const full = sessionToMarkdown(entry, { includeTools: true });
  assert.match(full, /~~~~json[\s\S]*~~~[\s\S]*~~~~/);
  assert.match(full, /emptyArgs[\s\S]*\{\}/);
  assert.match(full, /lookup[\s\S]*参数[\s\S]*lookup[\s\S]*结果/);
  assert.doesNotMatch(full, /### 工具结果 empty/);
  assert.doesNotMatch(full, /秘密/);
  assert.equal(sessionsToMarkdown([]), "");
  assert.equal(sessionsToMarkdown([entry]), text);
  assert.match(
    sessionsToMarkdown([empty, entry]),
    /^# 会话导出（2 条）[\s\S]*\n\n---\n\n## 标题[\s\S]*### 用户[\s\S]*### 助手/,
  );
  assert.equal(sessionExportFileName({ ...meta, title: ".. /:*?<>\\|\x01" }), "s1");
  assert.equal(sessionExportFileName({ ...meta, title: "CON" }), "s1");
  assert.equal(sessionExportFileName({ ...meta, title: "aux.txt" }), "s1");
  assert.equal(sessionExportFileName({ ...meta, title: "..A   B.." }), "A B");
  assert.equal(sessionExportFileName({ ...meta, title: "a".repeat(80) }).length, 60);
});

test("目录导出取消不写入，避开已有文件与批内重名", async () => {
  const api = await bundleAndImport("src/core/platform/ui/save-file.ts");
  const writes: string[] = [];
  let cancel = true;
  const globals = {
    ChromeUtils: {
      importESModule: () => ({
        FilePicker: class {
          file = "/dir";
          modeGetFolder = 2;
          returnCancel = 1;
          init(_: unknown, _title: string, mode: number) {
            assert.equal(mode, 2);
          }
          show() {
            return cancel ? 1 : 0;
          }
        },
      }),
    },
    Zotero: { getMainWindow: () => null },
    PathUtils: { join: (...paths: string[]) => paths.join("/") },
    IOUtils: {
      exists: (path: string) => path === "/dir/a.md",
      writeUTF8: (path: string) => writes.push(path),
      write: (path: string) => writes.push(path),
    },
  };
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  try {
    Object.assign(globalThis, globals);
    const files = [
      { name: "a", extension: "md", content: "text" },
      { name: "a", extension: "md", content: new Uint8Array() },
    ];
    assert.equal(await api.saveFilesToDirectory(files), 0);
    cancel = false;
    assert.equal(await api.saveFilesToDirectory(files), 2);
    assert.deepEqual(writes, ["/dir/a-2.md", "/dir/a-3.md"]);
  } finally {
    for (const key of Object.keys(globals)) {
      const descriptor = saved[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
