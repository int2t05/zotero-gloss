import assert from "node:assert/strict";
import { it } from "node:test";
import { syncDockedToolbar } from "../src/core/selection/docked-toolbar.ts";

it("停靠样式不重复注入，退出停靠时恢复原布局", () => {
  const styles = new Map<string, HTMLElement>();
  let ready = false;
  let missingButton = false;
  const owner = {} as Document;
  const reader = { tabID: "pdf", _iframe: { ownerDocument: owner } } as ZoteroReader;
  const doc = {
    querySelector: (selector: string) => {
      if (!ready) return null;
      if (selector === ".toolbar .start #numPages > div") return {};
      if (selector === ".toolbar .center.tools .toolbar-button") {
        return missingButton ? null : {};
      }
      return null;
    },
    head: { append: (el: HTMLElement) => styles.set(el.id, el) },
    createElement: () => ({
      remove() {
        styles.clear();
      },
    }),
    getElementById: (id: string) => styles.get(id),
  } as unknown as Document;
  syncDockedToolbar(doc, reader, owner, true);
  assert.equal(styles.size, 0);
  ready = true;
  missingButton = true;
  syncDockedToolbar(doc, reader, owner, true);
  assert.equal(styles.size, 0);
  missingButton = false;
  syncDockedToolbar(doc, reader, {} as Document, true);
  assert.equal(styles.size, 0);
  syncDockedToolbar(doc, reader, owner, true);
  const style = [...styles.values()][0];
  assert.ok(style);
  const narrow =
    style.textContent?.match(
      /@media\s*\(max-width:\s*850px\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/,
    )?.[1] ?? "";
  assert.match(narrow, /#numPages\s*>\s*div\s*\{[^}]*position:\s*static\b/);
  assert.match(narrow, /\.toolbar\s+\.start\s*\{[^}]*column-gap:\s*2px\b/);
  syncDockedToolbar(doc, reader, {} as Document, false);
  assert.equal(styles.size, 1);
  syncDockedToolbar(doc, reader, owner, true);
  assert.equal([...styles.values()][0], style);
  ready = false;
  syncDockedToolbar(doc, reader, owner, true);
  assert.equal(styles.size, 0);
  ready = true;
  syncDockedToolbar(doc, reader, owner, true);
  assert.equal(styles.size, 1);
  syncDockedToolbar(doc, reader, owner, false);
  assert.equal(styles.size, 0);
});
