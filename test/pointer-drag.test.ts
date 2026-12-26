import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  attachResizeHandles,
  bindPointerDrag,
  computeResizeRect,
  RESIZE_DIRS,
} from "../src/core/platform/ui/pointer-drag.ts";

interface FakePointerEvent {
  type?: string;
  pointerId?: number;
  clientX?: number;
}

type FakeEventListener = (ev: FakePointerEvent) => void;

interface FakeHandleNode {
  attrs: Record<string, string>;
  setAttribute: (k: string, v: string) => void;
  addEventListener: (t: string, fn: FakeEventListener) => void;
  trigger: (t: string, e: FakePointerEvent) => void;
}

/** 构造可手动派发事件的最小 HTMLElement 替身。 */
function createFakeTarget() {
  const listeners = new Map<string, Set<FakeEventListener>>();
  const captured: number[] = [];
  const removed: string[] = [];

  const target = {
    setPointerCapture(id: number) {
      captured.push(id);
    },
    addEventListener(type: string, fn: FakeEventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: FakeEventListener) {
      if (listeners.get(type)?.delete(fn)) removed.push(type);
    },
    dispatch(type: string, ev: FakePointerEvent = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
    captured,
    removed,
  };
  return target;
}

describe("pointer-drag", () => {
  for (const endEvent of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    it(`在 ${endEvent} 触发时单次结束并清理全部监听`, () => {
      const target = createFakeTarget();
      const moves: PointerEvent[] = [];
      const ends: PointerEvent[] = [];

      bindPointerDrag(target as unknown as HTMLElement, { pointerId: 7 } as PointerEvent, {
        onMove: (ev) => moves.push(ev),
        onEnd: (ev) => ends.push(ev),
      });

      assert.deepEqual(target.captured, [7]);
      target.dispatch("pointermove", { clientX: 10 });
      target.dispatch(endEvent, { type: endEvent });
      // 重复派发其它结束事件应保持幂等
      target.dispatch("pointerup", { type: "pointerup" });
      target.dispatch("pointercancel", { type: "pointercancel" });
      target.dispatch("lostpointercapture", { type: "lostpointercapture" });
      // 结束后再移动不再回调
      target.dispatch("pointermove", { clientX: 20 });

      assert.equal(moves.length, 1);
      assert.equal(ends.length, 1);
      assert.equal(ends[0]?.type, endEvent);
      for (const evName of ["pointermove", "pointerup", "pointercancel", "lostpointercapture"]) {
        assert.equal(target.listenerCount(evName), 0);
      }
    });
  }

  it("computeResizeRect 正确计算 8 向缩放并受最小宽高约束", () => {
    const start = { l: 100, t: 80, w: 300, h: 200 };
    assert.deepEqual(computeResizeRect(start, "se", 50, 40, 120, 100), {
      l: 100,
      t: 80,
      w: 350,
      h: 240,
    });
    // 向内收缩超过最小尺寸时，nw 方向需同步补偿 l/t 以保持右下角不动
    assert.deepEqual(computeResizeRect(start, "nw", 250, 180, 120, 100), {
      l: 280,
      t: 180,
      w: 120,
      h: 100,
    });
    assert.deepEqual(computeResizeRect(start, "e", -500, 0, 120, 100), {
      l: 100,
      t: 80,
      w: 120,
      h: 200,
    });
  });

  it("attachResizeHandles 挂载 8 个方向手柄并转发 pointerdown", () => {
    const nodes: FakeHandleNode[] = [];
    const fakeDoc = {
      createElementNS: (): FakeHandleNode => {
        const attrs: Record<string, string> = {};
        const handlers = new Map<string, FakeEventListener>();
        return {
          attrs,
          setAttribute: (k: string, v: string) => {
            attrs[k] = v;
          },
          addEventListener: (t: string, fn: FakeEventListener) => handlers.set(t, fn),
          trigger: (t: string, e: FakePointerEvent) => handlers.get(t)?.(e),
        };
      },
    };
    const container = {
      append: (el: FakeHandleNode) => nodes.push(el),
    };
    const started: Array<{ dir: string; pointerId: number }> = [];
    attachResizeHandles(
      fakeDoc as unknown as Document,
      container as unknown as HTMLElement,
      (e, dir) => {
        started.push({ dir, pointerId: e.pointerId });
      },
    );

    assert.equal(nodes.length, RESIZE_DIRS.length);
    assert.deepEqual(
      nodes.map((n) => n.attrs["data-dir"]),
      [...RESIZE_DIRS],
    );
    assert.ok(nodes.every((n) => n.attrs["class"] === "gl-rh"));

    assert.ok(nodes[0]);
    nodes[0].trigger("pointerdown", { pointerId: 3 });
    assert.deepEqual(started, [{ dir: RESIZE_DIRS[0], pointerId: 3 }]);
  });
});
