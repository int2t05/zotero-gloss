import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveConfigResolver, loadLiveConfig } from "../scripts/smoke-live.mjs";
const config = "API_KEY=secret\nOPENAI_BASE_URL=https://example.invalid/v1/\nOPENAI_MODEL=model";
test("offline never reads configuration and required mode fails closed", async () => {
  const options = { platform: "linux", ci: "", liveMode: "auto" } as const;
  let reads = 0;
  const read = async () => {
    reads++;
    return null;
  };
  assert.deepEqual(await loadLiveConfig(options, async () => config), {
    skipped: false,
    config: { apiKey: "secret", model: "model", baseUrl: "https://example.invalid/v1" },
  });
  assert.ok((await loadLiveConfig({ ...options, liveMode: "offline" }, read)).skipped);
  assert.ok((await loadLiveConfig({ ...options, ci: "true" }, read)).skipped);
  assert.ok((await loadLiveConfig({ ...options, platform: "win32" }, read)).skipped);
  assert.equal(reads, 0);
  await assert.rejects(
    loadLiveConfig({ ...options, keep: true }, async () => config),
    /keep/,
  );
  assert.ok((await loadLiveConfig(options, read)).skipped);
  await assert.rejects(loadLiveConfig({ ...options, liveMode: "required" }, read), /smoke.env/);
  await assert.rejects(
    loadLiveConfig({ ...options, liveMode: "required" }, async () =>
      config.replace("https", "http"),
    ),
    /配置/,
  );
});

test("最近一次脱敏 trace 独立归档并替换，不累积历史", async (t) => {
  const { archiveTrace } = await import("../scripts/smoke-live.mjs");
  const { mkdtemp, writeFile, readFile, rm, readdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const root = await mkdtemp(join((await import("node:os")).tmpdir(), "live-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "archive");
  for (const data of ["first", "last"]) {
    await writeFile(join(root, "trace.jsonl"), data);
    await archiveTrace(root, dir);
    assert.equal(await readFile(join(dir, "trace.jsonl"), "utf8"), data);
  }
  assert.deepEqual(await readdir(dir), ["trace.jsonl"]);
});

test("配置加载失败仅在首次抛出，后续场景跳过而不重复刷屏", async () => {
  const options = { platform: "linux", ci: "", liveMode: "required" } as const;
  let calls = 0;
  const failing = createLiveConfigResolver(options, async () => {
    calls++;
    throw new Error("缺少 smoke.env");
  });
  await assert.rejects(failing(), /缺少 smoke.env/);
  const second = await failing();
  const third = await failing();
  assert.equal(calls, 1);
  assert.equal(second.skipped, true);
  assert.equal(third.skipped, true);
  assert.equal(second.skipped ? second.detail : "", "真实推理配置加载失败，详见首个真实推理场景");
  assert.doesNotMatch(second.skipped ? second.detail : "", /缺少 smoke.env/);

  let syncCalls = 0;
  const syncFail = createLiveConfigResolver(options, () => {
    syncCalls++;
    throw new Error("同步配置错误");
  });
  await assert.rejects(syncFail(), /同步配置错误/);
  assert.equal((await syncFail()).skipped, true);
  assert.equal(syncCalls, 1);

  let okCalls = 0;
  const cached = createLiveConfigResolver(options, async () => {
    okCalls++;
    return {
      skipped: false,
      config: { apiKey: "k", model: "m", baseUrl: "https://example.invalid/v1" },
    };
  });
  const firstOk = await cached();
  const secondOk = await cached();
  assert.equal(okCalls, 1);
  assert.deepEqual(secondOk, firstOk);
});
