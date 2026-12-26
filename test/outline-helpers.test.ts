import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  anchorLabel,
  buildEvenOddHolePath,
  isInsideBox,
  rectSig,
} from "../src/core/outline/ui/geometry-helpers.ts";

describe("outline geometry helpers", () => {
  it("formats rect signature by rounding coordinates", () => {
    assert.equal(rectSig({ left: 10.4, top: 20.6, width: 100.2, height: 49.9 }), "10,21,100,50");
  });

  it("checks point inclusion with optional margin", () => {
    const box = { left: 10, top: 20, right: 50, bottom: 80 };
    assert.equal(isInsideBox(box, 10, 20), true);
    assert.equal(isInsideBox(box, 8, 20), false);
    assert.equal(isInsideBox(box, 8, 20, 4), true);
    assert.equal(isInsideBox(null, 10, 20), false);
  });

  it("builds evenodd hole path only when boxes overlap container", () => {
    const container = { left: 100, top: 100, width: 200, height: 200 };
    assert.equal(buildEvenOddHolePath(container, [{ left: 0, top: 0, right: 50, bottom: 50 }]), "");
    const path = buildEvenOddHolePath(
      container,
      [{ left: 120, top: 130, right: 160, bottom: 170 }],
      5,
    );
    assert.match(path, /^M0 0 H200 V200 H0 Z M15 25 H65 V75 H15 Z$/);
  });

  it("formats figure, table, quote and page anchor labels", () => {
    assert.equal(anchorLabel({ page: 5, figure: "Figure 2" }), "图 2 · p.5");
    assert.equal(anchorLabel({ page: 7, figure: "Table 1" }), "表 1 · p.7");
    assert.equal(anchorLabel({ page: 3, quote: "hello" }), "¶ p.3");
    assert.equal(anchorLabel({ page: 1 }), "p.1");
  });
});
