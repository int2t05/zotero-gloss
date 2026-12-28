import assert from "node:assert/strict";
import { it } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";
const { annotationTools }: typeof import("../src/core/annotation/annotation-tools.ts") =
  await bundleAndImport(
    "src/core/annotation/annotation-tools.ts",
    new Map([
      ["../platform/config", "export const getSettings=()=>({})"],
      ["@earendil-works/pi-ai", "export const Type=new Proxy({},{get:()=>()=>({})})"],
    ]),
  );
function setup() {
  const saves: string[] = [];
  const paper = { id: 1, key: "P", libraryID: 1, isAttachment: () => false };
  const attachment = {
    id: 2,
    key: "PDF",
    parentID: 1,
    parentItem: paper,
    libraryID: 1,
    isAttachment: () => true,
    isPDFAttachment: () => true,
  };
  function annotation(key: string) {
    return {
      key,
      libraryID: 1,
      parentID: 2,
      parentItem: attachment,
      deleted: false,
      annotationIsExternal: false,
      isEditable: () => true,
      isAnnotation: () => true,
      annotationColor: "#111111",
      annotationType: "highlight",
      annotationText: "quote " + key,
      annotationComment: "comment " + key,
      annotationAuthorName: "Alice",
      annotationPageLabel: "1",
      annotationSortIndex: "00000|000000|00000",
      annotationPosition: '{"pageIndex":0,"rects":[[1,2,3,4]]}',
      tags: [{ tag: key }],
      getTags() {
        return this.tags;
      },
      setTags(tags: { tag: string }[]) {
        this.tags = tags;
      },
      async saveTx() {
        saves.push(key);
        return true;
      },
    };
  }
  const a = annotation("A"),
    b = annotation("B");
  const items = new Map<string, unknown>([
    ["P", paper],
    ["A", a],
    ["B", b],
  ]);
  const host = {
    Items: { getByLibraryAndKey: (_: number, key: string) => items.get(key) },
    DataObjectUtilities: { generateKey: () => "NEW" },
    Annotations: {
      saveFromJSON: async (): Promise<void> => {
        throw Error("disk full");
      },
    },
  };
  Reflect.set(globalThis, "Zotero", host);
  const tools = annotationTools({
    paper: { libraryID: 1, itemKey: "P" },
    sessionId: "s",
    lastUserText: () => "修改批注",
    currentModel: () => null,
    notify() {},
  });
  async function run(changes: unknown[]) {
    const tool = tools.find((t) => t.name === "change_annotations");
    assert.ok(tool);
    return (await tool.execute("id", { changes })).details;
  }
  return { a, b, items, saves, host, run, tools };
}
it("原位改色和替换标签保留 key", async () => {
  const { a, saves, run } = setup();
  await run([{ action: "update", key: "A", color: "#123456", tags: [" #术语 ", "方法"] }]);
  assert.deepEqual(saves, ["A"]);
  assert.equal(a.key, "A");
  assert.equal(a.annotationColor, "#123456");
  assert.deepEqual(a.tags, [{ tag: "术语" }, { tag: "方法" }]);
});
it("更新批注标签拒绝 脉络 及颜色同义词且不写入", async () => {
  for (const [tag, expected] of [
    ["#脉络", "脉络"],
    ["脉络", "脉络"],
    ["yellow", "yellow"],
    ["#YELLOW", "YELLOW"],
    ["核心结论", "核心结论"],
    ["# 核心结论 ", "核心结论"],
  ] as const) {
    const { a, saves, run } = setup();
    const result = await run([
      { action: "update", key: "A", color: "#123456", tags: ["术语", tag] },
    ]);
    assert.match(
      JSON.stringify(result),
      new RegExp(`failed.*禁用标签（脉络或颜色同义词）：${expected}`),
    );
    assert.deepEqual(saves, []);
    assert.equal(a.annotationColor, "#111111");
    assert.deepEqual(a.tags, [{ tag: "A" }]);
  }
});
it("重建创建失败保留原批注，并区分已完成、失败与未执行", async () => {
  const { a, b, saves, run } = setup();
  const result = await run([
    { action: "update", key: "A", color: "#123456" },
    { action: "rebuild", key: "B", style: "underline" },
    { action: "update", key: "A", tags: [] },
  ]);
  assert.deepEqual(result, [
    { key: "A", action: "update", status: "success", destination: "A" },
    { key: "B", action: "rebuild", status: "failed", error: "Error: disk full" },
    { key: "A", action: "update", status: "skipped" },
  ]);
  assert.deepEqual(saves, ["A"]);
  assert.equal(b.deleted, false);
  assert.equal(a.tags.length, 1);
});
it("合并先保存引用、作者、标签，软删失败后重试不重复追加", async () => {
  const { a, b, saves, run } = setup();
  const batch = [{ action: "merge", key: "A", into: "B" }];
  const save = a.saveTx;
  a.saveTx = async () => {
    throw Error("locked");
  };
  assert.match(JSON.stringify(await run(batch)), /B.*locked/);
  assert.equal(a.deleted, false);
  assert.deepEqual(saves, ["B"]);
  assert.match(b.annotationComment, /comment B.*Alice.*quote A.*comment A/s);
  assert.deepEqual(b.tags, [{ tag: "B" }, { tag: "A" }]);
  a.saveTx = save;
  await run(batch);
  assert.deepEqual(saves, ["B", "A"]);
  assert.equal(a.deleted, true);
});
it("限制共享附件只暴露当前附件读取", () => {
  assert.deepEqual(
    annotationTools({
      paper: { libraryID: 1, itemKey: "P" },
      sessionId: "s",
      sharedAttachmentID: 2,
      lastUserText: () => "",
      currentModel: () => null,
      notify() {},
    }).map((t) => t.name),
    ["get_annotations"],
  );
});
it("拒绝合并外部、跨附件及已删除目标", async () => {
  for (const patch of [
    { annotationIsExternal: true },
    { parentID: 3 },
    { deleted: true },
    { libraryID: 2 },
  ]) {
    const { a, b, saves, run } = setup();
    Object.assign(b, patch);
    assert.match(JSON.stringify(await run([{ action: "merge", key: "A", into: "B" }])), /failed/);
    assert.deepEqual(saves, []);
    assert.equal(a.deleted, false);
  }
});
it("拒绝合并到非文字目标批注，允许合并到 highlight 或 underline", async () => {
  for (const badType of ["image", "note", "ink", ""]) {
    const { a, b, saves, run } = setup();
    b.annotationType = badType;
    const result = await run([{ action: "merge", key: "A", into: "B" }]);
    assert.match(JSON.stringify(result), /failed.*仅支持合并到文字高亮或下划线批注/);
    assert.deepEqual(saves, []);
    assert.equal(a.deleted, false);
  }
  const { a, b, saves, run } = setup();
  b.annotationType = "underline";
  const okResult = await run([{ action: "merge", key: "A", into: "B" }]);
  assert.match(JSON.stringify(okResult), /"status":"success"/);
  assert.deepEqual(saves, ["B", "A"]);
  assert.equal(a.deleted, true);
});
it("合并保存返回时目标内容已变化则保留来源", async () => {
  const { a, b, run } = setup();
  b.saveTx = async () => {
    b.annotationComment = "被改写";
    return true;
  };
  assert.match(JSON.stringify(await run([{ action: "merge", key: "A", into: "B" }])), /failed/);
  assert.equal(a.deleted, false);
});
it("已包含的多段评论不会重复追加", async () => {
  const { a, b, run } = setup();
  a.annotationComment = "first\n\nsecond";
  b.annotationComment = "intro\n\nfirst\n\nsecond";
  await run([{ action: "merge", key: "A", into: "B" }]);
  assert.equal(b.annotationComment.match(/first/g)?.length, 1);
});
it("各写工具描述均限制本轮和待确认对象，禁止跨批次继承", () => {
  const { tools } = setup();
  for (const name of [
    "create_highlight",
    "change_annotations",
    "delete_annotation",
    "update_annotation_comment",
  ]) {
    const description = tools.find((t) => t.name === name)?.description || "";
    assert.match(description, /current turn/);
    assert.match(description, /read-only/);
    assert.match(description, /pending/);
    assert.match(description, /completed/);
  }
});
it("来源评论仅为目标评论的子串时仍保留独立语义", async () => {
  const { a, b, run } = setup();
  a.annotationComment = "可用";
  b.annotationComment = "不可用";
  await run([{ action: "merge", key: "A", into: "B" }]);
  assert.match(b.annotationComment, /\n\n可用$/);
});
it("重建读回新批注并核对位置后才软删来源", async () => {
  for (const valid of [false, true]) {
    const { a, items, host, run } = setup();
    host.Annotations.saveFromJSON = async () => {
      assert.equal(a.deleted, false);
      items.set("NEW", {
        ...a,
        key: "NEW",
        annotationType: "underline",
        annotationComment: "comment A\n\nA · 1 · Alice",
        annotationPosition: valid ? a.annotationPosition : "{}",
      });
    };
    const result = await run([{ action: "rebuild", key: "A", style: "underline" }]);
    assert.equal(a.deleted, valid);
    assert.match(JSON.stringify(result), valid ? /success/ : /failed/);
  }
});
for (const field of ["annotationText", "annotationPageLabel", "annotationSortIndex"] as const) {
  it(`合并保存期间 ${field} 改变则保留来源`, async () => {
    const { a, b, run } = setup();
    b.annotationText = a.annotationText;
    b.saveTx = async () => {
      (field === "annotationText" ? b : a)[field] = "changed";
      return true;
    };
    const result = await run([{ action: "merge", key: "A", into: "B" }]);
    assert.equal(a.deleted, false);
    assert.match(JSON.stringify(result), /failed/);
  });
}
for (const field of ["annotationColor", "annotationPageLabel"]) {
  it(`重建读回 ${field} 不符则保留来源`, async () => {
    const { a, items, host, run } = setup();
    host.Annotations.saveFromJSON = async () => {
      items.set("NEW", {
        ...a,
        key: "NEW",
        annotationType: "underline",
        annotationComment: "comment A\n\nA · 1 · Alice",
        [field]: "changed",
      });
    };
    await run([{ action: "rebuild", key: "A", style: "underline" }]);
    assert.equal(a.deleted, false);
  });
}
it("禁止通过 item_key 把高亮写入其他论文", async () => {
  const { tools } = setup();
  const create = tools.find((t) => t.name === "create_highlight");
  assert.ok(create);
  await assert.rejects(
    create.execute("id", { item_key: "OTHER", quote: "quote" }),
    /仅可在当前论文/,
  );
});
