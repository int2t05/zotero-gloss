import test from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { toolCases } from "../scripts/tool-cases.mjs";

test("每个内置工具各有一对无名称提示的用例，模拟历史调用与结果配对", () => {
  const names = globSync("src/core/**/*-tools.ts").flatMap((path) =>
    Array.from(readFileSync(path, "utf8").matchAll(/^\s*name: "(\w+)",/gm), (m) => m[1]),
  );
  assert.equal(names.length, 22);
  assert.deepEqual(
    toolCases.map((c) => c.id).sort(),
    names.flatMap((n) => [n + "-yes", n + "-no"]).sort(),
  );
  for (const c of toolCases) {
    assert.equal(c.id, c.tool + (c.positive ? "-yes" : "-no"));
    assert.ok(c.user.trim() && !names.some((name) => name && c.user.includes(name)), c.id);
    if (c.history) {
      const calls = c.history.flatMap((m) => m.tool_calls ?? []);
      assert.ok(calls.length);
      assert.deepEqual(
        calls.map((call) => call.id),
        c.history.filter((m) => m.role === "tool").map((m) => m.tool_call_id),
      );
    }
  }
});
