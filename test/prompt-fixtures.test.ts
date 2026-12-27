import assert from "node:assert/strict";
import { it } from "node:test";
const path = "../scripts/prompt-fixtures.mjs";
it("生产提示词夹具仅导出工具契约及可评分任务", async () => {
  const { fixtures } = await import(path);
  const { tools, system, cases } = await fixtures();
  assert.equal(new Set(tools.map((t: { function: { name: string } }) => t.function.name)).size, 22);
  assert.match(system, /Zotero item_key: DEMO1234/);
  assert.equal(
    tools
      .find((t: { function: { name: string } }) => t.function.name === "read")
      .function.description.includes("/fixture"),
    true,
  );
  for (const t of tools) {
    assert.equal(t.type, "function");
    assert.equal(t.function.parameters.type, "object");
    assert.ok(!("execute" in t.function));
  }
  assert.deepEqual(
    cases.map((c: { id: string }) => c.id),
    [
      "translate",
      "explain",
      "summarize",
      "title",
      "memory",
      "image-explain-text",
      "image-transcribe-text",
      "outline-survey",
      "cli",
      "custom-memory",
      "grounding",
      "uncertain",
      "cli-guard",
      "vision",
      "cli-vision",
      "ask",
      "translate-auto",
      "format",
      "image-explain",
      "image-transcribe",
    ],
  );
  for (const c of cases) {
    assert.ok(
      (c.id === "outline-survey" ? c.system === "" : c.system) && c.user && c.expected.length,
    );
    assert.doesNotMatch(c.user, /\{page\}|\{text\}/);
  }
});
