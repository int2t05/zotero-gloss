import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

function setGlobal(key: string, value: unknown): () => void {
  const existed = Object.hasOwn(globalThis, key);
  const prev: unknown = Reflect.get(globalThis, key);
  Reflect.set(globalThis, key, value);
  return () => {
    if (existed) Reflect.set(globalThis, key, prev);
    else Reflect.deleteProperty(globalThis, key);
  };
}

test("管理页挂载、复用、关闭重开与卸载", async () => {
  const { SESSIONS_TAB_TYPE, SessionsTab } = await bundleAndImport(
    "src/core/platform/ui/sessions-tab.ts",
  );
  const restoreBuild = setGlobal("__BUILD_ID__", "build");
  const selected: string[] = [];
  const closed: string[] = [];
  let count = 0;
  let onClose: (() => void) | undefined;
  let src = "";
  const frame = {
    setAttribute(k: string, v: string) {
      if (k === "src") src = v;
    },
  };
  const tabs: ZoteroTabsGlobal = {
    select: (id) => selected.push(id),
    add(opts) {
      assert.deepEqual(
        { ...opts, onClose: undefined },
        { type: SESSIONS_TAB_TYPE, title: "会话管理", data: {}, select: true, onClose: undefined },
      );
      onClose = opts.onClose;
      return {
        id: String(++count),
        container: {
          style: {},
          append(child: unknown) {
            assert.equal(child, frame);
          },
        } as unknown as HTMLElement,
      };
    },
    _getTab: (id) => ({ id, tab: { id, type: SESSIONS_TAB_TYPE } }),
    close(id, opts) {
      assert.deepEqual(opts, { skipHistory: true, skipWindowClose: true, skipFocus: true });
      closed.push(String(id));
    },
  };
  const page = new SessionsTab({
    Zotero_Tabs: tabs,
    document: {
      createElementNS(_: string, tag: string) {
        assert.equal(tag, "iframe");
        return frame;
      },
    },
  });
  try {
    assert.equal(page.open(), "1");
    assert.equal(src, "chrome://gloss/content/sessions.html?v=build");
    assert.equal(page.open(), "1");
    assert.deepEqual(selected, ["1"]);
    onClose?.();
    assert.equal(page.open(), "2");
    page.destroy();
    page.destroy();
    assert.deepEqual(closed, ["2"]);
    tabs._tabs = [{ id: "other", type: SESSIONS_TAB_TYPE }];
    assert.equal(page.open(), "other");
    assert.deepEqual(selected, ["1", "other"]);
    assert.equal(count, 2);
    assert.equal(new SessionsTab({ Zotero_Tabs: {} }).open(), null);
  } finally {
    restoreBuild();
  }
});

test("管理页只通过 last 获取最近文献，删除后失效", async () => {
  const { ContextTracker } = await bundleAndImport("src/core/platform/context.ts");
  const item = { libraryID: 1, key: "K", deleted: false };
  const tabs = { selectedType: "library" };
  const restoreZotero = setGlobal("Zotero", {
    getMainWindow: () => ({ Zotero_Tabs: tabs, ZoteroPane: { getSelectedItems: () => [item] } }),
    Items: { getByLibraryAndKey: () => item },
  });
  try {
    const tracker = new ContextTracker();
    tracker.refresh();
    const paper = tracker.get();
    assert.equal(paper?.ref.itemKey, "K");
    tabs.selectedType = "gloss-sessions";
    tracker.refresh();
    assert.equal(tracker.get(), null);
    assert.equal(tracker.last(), paper);
    item.deleted = true;
    assert.equal(tracker.last(), null);
    item.deleted = false;
    assert.equal(tracker.last(), null);
  } finally {
    restoreZotero();
  }
});

test("打开会话先校验文献并激活，再定位文献并通知侧栏", async () => {
  const { findLibraryTabId, openPaperSession } = await bundleAndImport(
    "src/core/platform/ui/sessions-tab.ts",
  );
  assert.equal(findLibraryTabId({ _tabs: [{ id: "lib-0", type: "library" }] }), "lib-0");
  assert.equal(findLibraryTabId({ _tabs: [{ id: "lib-1", type: "library-unloaded" }] }), "lib-1");
  assert.equal(findLibraryTabId({ _tabs: [{ id: "s", type: "gloss-sessions" }] }), null);
  assert.equal(findLibraryTabId({ _tabs: [{ id: "u" }] }), null);
  const restoreZotero = setGlobal("Zotero", { logError() {} });
  const ref = { libraryID: 1, itemKey: "K" };
  const meta = { ...ref, id: "S" };
  const item = { id: 2 };
  const reader = { tabID: "R" };
  try {
    for (const mode of ["missing", "deleted", "gone", "reuse", "pdf", "library", "failure"]) {
      const calls: string[] = [];
      const run = () =>
        openPaperSession("S", {
          getSession: async (id: string) => (id === "S" && mode !== "missing" ? meta : null),
          setActive: async (r: unknown, id: string) => {
            assert.deepEqual(r, ref);
            calls.push("active:" + id);
          },
          getItem: () => {
            calls.push("item");
            return mode === "gone" ? null : mode === "deleted" ? { deleted: true } : item;
          },
          findReaderForPaper: () => (mode === "reuse" ? reader : null),
          getMainAttachment: async () => {
            calls.push("attachment");
            return { id: 3, isPDFAttachment: () => mode !== "library" };
          },
          ensureReader: async (id: number) => {
            calls.push("open:" + id);
            if (mode === "failure") throw Error("PDF");
            return reader;
          },
          selectReaderTab: (r: unknown) => {
            assert.equal(r, reader);
            calls.push("reader");
          },
          selectLibraryItem: async (i: unknown) => {
            assert.equal(i, item);
            calls.push("library");
          },
          notifyFallback: () => calls.push("notice"),
          refreshContext: () => calls.push("refresh"),
          showPanel: () => calls.push("panel"),
          emitOpenSession: (m: unknown) => {
            assert.equal(m, meta);
            calls.push("event");
          },
        });
      if (mode === "missing") {
        assert.equal(await run(), false);
        assert.deepEqual(calls, []);
        continue;
      }
      if (mode === "gone" || mode === "deleted") {
        await assert.rejects(run, /目标文献不存在或已在回收站/);
        assert.deepEqual(calls, ["item"]);
        continue;
      }
      const start = ["item", "active:S"];
      assert.equal(await run(), true);
      const path =
        mode === "reuse"
          ? ["reader"]
          : mode === "library"
            ? ["attachment", "library"]
            : mode === "pdf"
              ? ["attachment", "open:3", "reader"]
              : ["attachment", "open:3", "library", "notice"];
      assert.deepEqual(calls, [...start, ...path, "refresh", "panel", "event"], mode);
    }
  } finally {
    restoreZotero();
  }
});

test("回退选中目标文献失败时保留 PDF 打开失败语义且不误报已选中", async () => {
  const { openPaperSession } = await bundleAndImport("src/core/platform/ui/sessions-tab.ts");
  const logged: unknown[] = [];
  const restoreZotero = setGlobal("Zotero", { logError: (err: unknown) => logged.push(err) });
  const pdfError = new Error("PDF 损坏");
  const fallbackError = new Error("无法选中目标文献");
  const ref = { libraryID: 1, itemKey: "K" };
  const meta = { ...ref, id: "S" };
  const calls: string[] = [];
  try {
    await assert.rejects(
      () =>
        openPaperSession("S", {
          getSession: async () => meta,
          setActive: async (_r: unknown, id: string) => calls.push("active:" + id),
          getItem: () => {
            calls.push("item");
            return { id: 2 };
          },
          findReaderForPaper: () => null,
          getMainAttachment: async () => {
            calls.push("attachment");
            return { id: 3, isPDFAttachment: () => true };
          },
          ensureReader: async (id: number) => {
            calls.push("open:" + id);
            throw pdfError;
          },
          selectReaderTab: () => calls.push("reader"),
          selectLibraryItem: async () => {
            calls.push("library");
            throw fallbackError;
          },
          notifyFallback: () => calls.push("notice"),
          refreshContext: () => calls.push("refresh"),
          showPanel: () => calls.push("panel"),
          emitOpenSession: () => calls.push("event"),
        }),
      (err: unknown) =>
        err instanceof Error &&
        err.message === "无法打开 PDF（PDF 损坏），回退文库失败：无法选中目标文献" &&
        err.cause === fallbackError,
    );
    assert.deepEqual(logged, [pdfError]);
    assert.deepEqual(calls, ["item", "active:S", "attachment", "open:3", "library"]);
  } finally {
    restoreZotero();
  }
});

test("重命名保留会话，删除当前会话后回退或清空", async () => {
  const { resolveNextActive } = await bundleAndImport("src/web/chat-sessions-sync.ts");
  const list = [{ id: "B" }, { id: "A", title: "新名称" }];
  assert.equal(await resolveNextActive(list, "A", false, async () => assert.fail()), "A");
  assert.equal(await resolveNextActive(list, "C", false, async () => "B"), "B");
  assert.equal(await resolveNextActive([], "C", false, async () => null), null);
  assert.equal(await resolveNextActive(list, "A", true, async () => "B"), "B");
});
