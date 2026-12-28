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
