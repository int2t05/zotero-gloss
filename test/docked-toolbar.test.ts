import assert from "node:assert/strict";
import { it } from "node:test";
import { syncDockedToolbar } from "../src/core/selection/docked-toolbar.ts";

it("停靠样式不重复注入，退出停靠时恢复原布局", () => {
  const styles = new Map<string, HTMLElement>();
  const doc = {
    head: { append: (el: HTMLElement) => styles.set(el.id, el) },
    createElement: () => ({
      remove() {
        styles.clear();
      },
    }),
    getElementById: (id: string) => styles.get(id),
  } as unknown as Document;
  syncDockedToolbar(doc, true);
  const style = [...styles.values()][0];
  assert.ok(style);
  syncDockedToolbar(doc, true);
  assert.equal([...styles.values()][0], style);
  syncDockedToolbar(doc, false);
  assert.equal(styles.size, 0);
});
