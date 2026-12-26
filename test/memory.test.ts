import assert from "node:assert/strict";
import { it } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

const ref = { libraryID: 1, itemKey: "ABCDEFGH" };
const md = "## 研究结论与理解\n- 结论\n\n## 已核查的事实与疑点\n\n## 待跟进问题";
function fixture() {
  const files = new Map<string, string>();
  Object.assign(globalThis, {
    Zotero: {
      Libraries: { userLibraryID: 1 },
      DataDirectory: { dir: "data" },
      debug: () => {},
      File: { pathToFile: () => ({ exists: () => false }) },
    },
    PathUtils: { join: (...parts: string[]) => parts.join("/") },
    IOUtils: {
      exists: async (p: string) => files.has(p),
      makeDirectory: async () => {},
      readUTF8: async (p: string) => files.get(p),
      writeUTF8: async (p: string, t: string) => files.set(p, t),
    },
  });
  return files;
}

it("论文记忆按库和论文隔离，拒绝路径穿越，空文件不注入", async () => {
  const files = fixture();
  const { readMemory, writeMemory, memoryPrompt } = await bundleAndImport(
    "src/core/memory/memory.ts",
  );
  for (const itemKey of ["../abcde", "abcDEF12", "AAAAAAA/", "12345678.md", ""])
    await assert.rejects(readMemory({ ...ref, itemKey }));
  assert.equal(memoryPrompt(await readMemory(ref)), "");
  files.set("data/gloss/memory/ABCDEFGH.md", "  \n");
  assert.equal(memoryPrompt(await readMemory(ref)), "");
  await writeMemory(ref, md);
  assert.equal(files.get("data/gloss/memory/ABCDEFGH.md"), md);
  assert.equal(await readMemory({ ...ref, libraryID: 2 }), "");
  await writeMemory({ ...ref, libraryID: 2 }, md.replace("- 结论", "- 群组"));
  assert.match(files.get("data/gloss/memory/2/ABCDEFGH.md") ?? "", /群组/);
  assert.equal(await readMemory(ref), md);
  assert.equal(await readMemory({ ...ref, itemKey: "ABCD1234" }), "");
  assert.ok(memoryPrompt(await readMemory(ref)).includes("结论"));
  await writeMemory(ref, md.replace("结论\n", "新结论\n"));
  assert.match(await readMemory(ref), /新结论/);
  await assert.rejects(writeMemory(ref, md.replace("- 结论", "- " + "字".repeat(1500))));
  assert.match(await readMemory(ref), /新结论/);
});
it("仅当前轮明确要求时记录原话，不向临时共享暴露记忆", async () => {
  fixture();
  const { memoryTools } = await bundleAndImport(
    "src/core/memory/memory-tools.ts",
    new Map([["../pdf/paper", "export const getItem=()=>null,resolveItemKey=()=>null;"]]),
  );
  let text = "不要记住这个结论";
  const ctx = { paper: ref, lastUserText: () => text };
  assert.deepEqual(memoryTools({ ...ctx, sharedAttachmentID: 42 }), []);
  const [read, write] = memoryTools(ctx);
  assert.equal(read.name, "memory_read");
  assert.equal(write.name, "memory_write");
  await assert.rejects(write.execute("", {}), /明确/);
  for (text of ["记住了吗", "记住这个词很难", "Remember this?", "记下："]) {
    await assert.rejects(write.execute("", {}), /明确/);
  }
  text = "请记住：结论";
  await Promise.all([write.execute("", {}), write.execute("", {})]);
  assert.equal((await read.execute("", {})).content[0].text, md);
});
it("两轮后防抖，仅发送增量；拒绝编造，冲突保留手动记录，取消后不再写入", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fixture();
  const { MemoryDistiller, readMemory, appendMemoryEntry } = await bundleAndImport(
    "src/core/memory/memory.ts",
  );
  const sent: string[] = [];
  let response = '[{"section":0,"quote":"结论"}]';
  let beforeReturn = async () => {};
  const job = new MemoryDistiller(ref, async (input: { messages: { content: string }[] }) => {
    sent.push(input.messages[0]?.content ?? "");
    await beforeReturn();
    return response;
  });
  const tick = async () => {
    t.mock.timers.tick(3000);
    await new Promise((resolve) => setImmediate(resolve));
  };
  job.add("m", "第一问", "结论");
  await tick();
  assert.equal(sent.length, 0);
  job.add("m", "第二问", "结论");
  await tick();
  assert.equal(sent.length, 1);
  assert.equal(await readMemory(ref), md);
  response = '[{"section":1,"quote":"杜撰"}]';
  job.add("m", "第三问", "事实");
  job.flush();
  job.flush();
  await tick();
  assert.ok(sent[1] && !sent[1].includes("第一问"));
  assert.equal(await readMemory(ref), md);
  response = '[{"section":1,"quote":"事实","replaces":"结论"}]';
  beforeReturn = () => appendMemoryEntry(ref, "并发写入");
  job.flush();
  await tick();
  assert.match(await readMemory(ref), /并发写入/);
  assert.ok((await readMemory(ref)).includes("- 结论"));
  beforeReturn = async () => {};
  job.flush();
  await tick();
  assert.ok(!(await readMemory(ref)).includes("- 结论"));
  assert.match(await readMemory(ref), /- 事实/);
  job.add("m", "第四问", "事实");
  job.flush();
  job.cancel();
  await tick();
  assert.equal(sent.length, 4);
});

it("旧模型失败不阻塞后续模型，无法禁用原生工具时不发送沉淀请求", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fixture();
  const { MemoryDistiller, readMemory } = await bundleAndImport("src/core/memory/memory.ts");
  const calls: string[] = [];
  const job = new MemoryDistiller(
    ref,
    async (input: { messages: Array<{ content: string }> }, opts: { model: string }) => {
      calls.push(opts.model);
      if (opts.model === "broken") throw new Error("不可用");
      assert.doesNotMatch(JSON.stringify(input), /旧问题|不外发/);
      return '[{"section":0,"quote":"结论"}]';
    },
  );
  job.add("broken", "旧问题", "模型回答");
  job.add("deepseek-flash", "新问题", "结论");
  job.add("agy:model", "不外发", "回答");
  job.add("codex:model", "不外发", "回答");
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(3000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(calls, ["broken", "deepseek-flash"]);
  assert.equal(await readMemory(ref), md);
});

it("沉淀菜单与后台统一识别无法关闭工具的 CLI", async () => {
  const { canDistillMemory } = await bundleAndImport("src/core/memory/memory.ts");
  for (const model of ["codex", "agy", "codex:model", "agy:model"])
    assert.equal(canDistillMemory(model), false);
  for (const model of ["claude-code", "deepseek-flash"])
    assert.equal(canDistillMemory(model), true);
});
