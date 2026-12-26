/**
 * 按 Document 生命周期整体创建/销毁的文章脉络树视图（OutlineTreeView）。
 * 跨 Gecko docgroup 重建时直接销毁旧实例并在目标文档新建，
 * 从结构上消除逐字段手工清空引用的脆弱逻辑。
 */
import {
  flattenOutline,
  outlineToMarkdown,
  RELATION_LABELS,
  type OutlineAnchor,
  type OutlineNode,
  type OutlineSection,
  type PaperOutline,
} from "../outline-schema";
import { h } from "../../platform/ui/dom";
import { makeSvgEl } from "./outline-svg";
import { anchorLabel } from "./geometry-helpers";

export interface TreeViewCallbacks {
  getExpandedSet(paperKey: string): Set<string>;
  getSeenSet(paperKey: string): Set<string>;
  getActiveId(): string | null;
  onSelect(id: string): void;
  onJump(anchor: OutlineAnchor): void;
  onCopy(button: HTMLElement, text: string): void;
  scheduleFrame(cb: () => void): number;
  cancelFrame(id: number): void;
}

function chipTitle(a: OutlineAnchor, status?: string): string {
  if (status) return [status, a.quote || a.caption, `第 ${a.page} 页`].filter(Boolean).join(" · ");
  return a.quote ? `“${a.quote}”` : a.caption || `第 ${a.page} 页`;
}

export class OutlineTreeView {
  readonly doc: Document;
  private callbacks: TreeViewCallbacks;
  private _body: HTMLElement;
  private tree: HTMLElement | null = null;
  private treeKey = "";
  private outline: PaperOutline | null = null;
  private rows = new Map<string, HTMLElement>();
  private nodeData = new Map<string, OutlineNode>();
  private currentChip: { id: string; index: number } | null = null;
  private arcsRaf = 0;

  constructor(doc: Document, callbacks: TreeViewCallbacks) {
    this.doc = doc;
    this.callbacks = callbacks;
    this._body = h(doc, "div", { class: "glo-body" });
  }

  get body(): HTMLElement {
    return this._body;
  }

  get hasTree(): boolean {
    return this.tree !== null;
  }

  getRow(id: string): HTMLElement | undefined {
    return this.rows.get(id);
  }

  getChipElements(nodeId: string): NodeListOf<Element> | undefined {
    return this.rows.get(nodeId)?.firstElementChild?.querySelectorAll(".glo-chip");
  }

  /** 按序写入节点各页码索引的重点定位状态；缺省的恢复为原文提示。 */
  setChipStatuses(nodeId: string, statuses: readonly string[]): void {
    const chips = this.getChipElements(nodeId);
    this.nodeData.get(nodeId)?.anchors.forEach((a, i) => {
      chips?.[i]?.setAttribute("title", chipTitle(a, statuses[i]));
    });
  }

  /** 增量同步脉络树 DOM（流式追加新节点时触发增长动画）。 */
  reconcile(pk: string, o: PaperOutline, streaming: boolean): void {
    this.outline = o;
    if (this.treeKey !== pk || !this.tree) {
      this.currentChip = null;
      this.rows.clear();
      this._body = h(this.doc, "div", { class: "glo-body" });
      this.tree = h(this.doc, "div", { class: "glo-tree" });
      this._body.append(this.tree);
      this.treeKey = pk;
    }
    this.nodeData.clear();
    for (const f of flattenOutline(o)) this.nodeData.set(f.node.id, f.node);
    this.tree.classList.toggle("glo-has-arcs", o.relations.length > 0);
    this.reconcileList(pk, this.tree, o.sections, 0, "", "", streaming);
    let arcs = this._body.querySelector(".glo-arcs");
    if (o.relations.length && !arcs) {
      arcs = makeSvgEl(this.doc, "svg", { class: "glo-arcs" });
      this._body.append(arcs);
    } else if (!o.relations.length && arcs) {
      arcs.remove();
    }
    this._body.classList.toggle("glo-streaming", streaming);
    this.applyActive(this.callbacks.getActiveId());
    if (o.relations.length) this.scheduleDrawArcs();
  }

  /** 清空当前树节点与数据映射。 */
  clear(): void {
    this.cancelArcsFrame();
    this.outline = null;
    this.currentChip = null;
    this.rows.clear();
    this.nodeData.clear();
    this.tree = null;
    this.treeKey = "";
  }

  /** 同步高亮选中态。 */
  applyActive(activeId: string | null): void {
    for (const [id, el] of this.rows) el.classList.toggle("glo-active", id === activeId);
    if (this.currentChip?.id !== activeId) this.setCurrentChip(null);
    else
      this.getChipElements(activeId)?.[this.currentChip.index]?.setAttribute(
        "aria-current",
        "location",
      );
  }

  private setCurrentChip(next: { id: string; index: number } | null): void {
    if (this.currentChip) {
      const { id, index } = this.currentChip;
      this.getChipElements(id)?.[index]?.removeAttribute("aria-current");
    }
    this.currentChip = next;
  }

  /** 更新当前阅读页码对应的章节高亮。 */
  updateReadingSection(o: PaperOutline | null, page: number): void {
    if (!o || page < 1) return;
    let best: string | null = null;
    let bestPage = -1;
    for (const s of o.sections) {
      const pages = flattenOutline({ ...o, sections: [s] })
        .flatMap((f) => f.node.anchors.map((a) => a.page))
        .filter(Boolean);
      if (!pages.length) continue;
      const min = Math.min(...pages);
      if (min <= page && min >= bestPage) {
        bestPage = min;
        best = s.id;
      }
    }
    for (const s of o.sections) this.rows.get(s.id)?.classList.toggle("glo-reading", s.id === best);
  }

  /** 展开或折叠指定节点并重绘关系弧。 */
  setOpen(id: string, open: boolean): void {
    const set = this.callbacks.getExpandedSet(this.treeKey);
    if (open) set.add(id);
    else set.delete(id);
    this.rows.get(id)?.classList.toggle("glo-open", open);
    this.drawArcs();
  }

  /** 全部展开或全部折叠。 */
  toggleAll(): void {
    if (!this.outline) return;
    const set = this.callbacks.getExpandedSet(this.treeKey);
    const all = flattenOutline(this.outline).filter((f) => f.node.children.length);
    const anyClosed = all.some((f) => !set.has(f.node.id));
    for (const f of all) this.setOpen(f.node.id, anyClosed);
  }

  /** 展开祖先链、滚动到目标节点并闪烁提示。 */
  reveal(id: string): void {
    const el = this.rows.get(id);
    if (!el) return;
    let p = el.parentElement;
    while (p && p !== this._body) {
      const pid = p.classList.contains("glo-node") ? p.getAttribute("data-id") : null;
      if (pid) this.setOpen(pid, true);
      p = p.parentElement;
    }
    this._body.querySelector(".glo-flash")?.classList.remove("glo-flash");
    this.setCurrentChip(null);
    this.callbacks.onSelect(id);
    el.firstElementChild?.scrollIntoView({ block: "center", behavior: "smooth" });
    void el.offsetWidth;
    el.classList.add("glo-flash");
  }

  scheduleDrawArcs(): void {
    this.cancelArcsFrame();
    this.arcsRaf = this.callbacks.scheduleFrame(() => {
      this.arcsRaf = 0;
      this.drawArcs();
    });
  }

  drawArcs(): void {
    const arcs = this._body.querySelector(".glo-arcs");
    if (!arcs || !this.outline) return;
    arcs.textContent = "";
    const height = this._body.scrollHeight;
    arcs.setAttribute("height", String(height));
    arcs.setAttribute("width", "22");
    const base = this._body.getBoundingClientRect().top - this._body.scrollTop;
    const lanes: number[] = [];
    for (const r of this.outline.relations) {
      const a = this.visibleRow(r.from);
      const b = this.visibleRow(r.to);
      if (!a || !b || a === b) continue;
      const y1 = a.getBoundingClientRect().top - base + 11;
      const y2 = b.getBoundingClientRect().top - base + 11;
      const span = Math.abs(y2 - y1);
      const lane = lanes.filter((l) => l > 0).length % 3;
      lanes.push(span);
      const d = Math.min(18, 6 + span / 40 + lane * 3);
      const attrs: Record<string, string> = {
        d: `M 21 ${y1} C ${21 - d} ${y1}, ${21 - d} ${y2}, 21 ${y2}`,
        class: "glo-arc",
        "data-from": r.from,
        "data-to": r.to,
      };
      if (r.type === "tradeoffs") attrs["stroke-dasharray"] = "3 3";
      arcs.append(makeSvgEl(this.doc, "path", attrs));
      arcs.append(
        makeSvgEl(this.doc, "circle", {
          cx: "21",
          cy: String(y2),
          r: "2",
          class: "glo-arc-dot",
          "data-from": r.from,
          "data-to": r.to,
        }),
      );
    }
  }

  destroy(): void {
    this.cancelArcsFrame();
    this.currentChip = null;
    this.rows.clear();
    this.nodeData.clear();
    this.outline = null;
    this.tree = null;
    this.treeKey = "";
  }

  private cancelArcsFrame(): void {
    if (!this.arcsRaf) return;
    this.callbacks.cancelFrame(this.arcsRaf);
    this.arcsRaf = 0;
  }

  private reconcileList(
    pk: string,
    container: HTMLElement,
    nodes: OutlineNode[],
    depth: number,
    prefix: string,
    sectionKey: string,
    animate: boolean,
  ): void {
    const seen = this.callbacks.getSeenSet(pk);
    const expanded = this.callbacks.getExpandedSet(pk);
    nodes.forEach((n, i) => {
      const num = depth === 0 ? String(i + 1) : `${prefix}.${i + 1}`;
      const section = depth === 0 ? (n as OutlineSection).key : sectionKey;
      let el = this.rows.get(n.id);
      if (!el || el.parentElement !== container) {
        el?.remove();
        el = this.createNode(n.id, depth, section);
        if (depth === 0 && !seen.has(n.id)) expanded.add(n.id);
        seen.add(n.id);
        if (animate) {
          const grown = el;
          grown.classList.add("glo-grow");
          grown.addEventListener("animationend", () => grown.classList.remove("glo-grow"), {
            once: true,
          });
        }
        this.rows.set(n.id, el);
      }
      if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
      this.updateNode(el, n, depth, num, expanded);
      const kids = el.querySelector(":scope > .glo-children") as HTMLElement;
      this.reconcileList(pk, kids, n.children, depth + 1, num, section, animate);
    });
    while (container.children.length > nodes.length) {
      const last = container.lastElementChild as HTMLElement;
      const id = last.getAttribute("data-id");
      if (id) this.rows.delete(id);
      last.remove();
    }
  }

  private createNode(id: string, depth: number, section: string): HTMLElement {
    const doc = this.doc;
    const el = h(doc, "div", {
      class: `glo-node glo-d${depth}`,
      "data-id": id,
      "data-section": section,
    });
    const twisty = h(doc, "span", { class: "glo-twisty" });
    twisty.addEventListener("click", (e) => {
      e.stopPropagation();
      const n = this.nodeData.get(id);
      if (n?.children.length)
        this.setOpen(id, !this.callbacks.getExpandedSet(this.treeKey).has(id));
    });
    const title = h(doc, "div", { class: "glo-title" }, [
      h(doc, "span", { class: "glo-num" }),
      h(doc, "span", { class: "glo-title-text" }),
    ]);
    const text = h(doc, "div", { class: "glo-text" }, [
      title,
      h(doc, "div", { class: "glo-badges" }),
      h(doc, "div", { class: "glo-sum", hidden: "true" }),
      h(doc, "div", { class: "glo-anchors" }),
      h(doc, "div", { class: "glo-rels" }),
    ]);
    const copy = h(doc, "button", {
      class: "glo-btn glo-copy-branch",
      title: "复制此分支及原文",
      text: "⧉",
    });
    copy.addEventListener("click", (e) => {
      e.stopPropagation();
      const node = this.nodeData.get(id);
      if (this.outline && node)
        this.callbacks.onCopy(copy, outlineToMarkdown(this.outline, true, node));
    });
    title.append(copy);
    const row = h(doc, "div", { class: "glo-row" }, [twisty, text]);
    row.addEventListener("click", () => {
      const n = this.nodeData.get(id);
      if (!n) return;
      if (n.children.length && !this.callbacks.getExpandedSet(this.treeKey).has(id))
        this.setOpen(id, true);
      const a = n.anchors.find((x) => x.quote || x.figure) || n.anchors[0];
      this.setCurrentChip(a ? { id, index: n.anchors.indexOf(a) } : null);
      this.callbacks.onSelect(id);
      if (a) this.callbacks.onJump(a);
    });
    row.addEventListener("mouseenter", () => this.hoverArcs(id, true));
    row.addEventListener("mouseleave", () => this.hoverArcs(id, false));
    el.append(row, h(doc, "div", { class: "glo-children" }));
    return el;
  }

  private updateNode(
    el: HTMLElement,
    n: OutlineNode,
    depth: number,
    num: string,
    expanded: Set<string>,
  ): void {
    const doc = this.doc;
    const hasKids = n.children.length > 0;
    el.classList.toggle("glo-has-kids", hasKids);
    el.classList.toggle("glo-open", expanded.has(n.id));
    const row = el.firstElementChild as HTMLElement;
    const setText = (sel: string, v: string) => {
      const x = row.querySelector(sel) as HTMLElement;
      if (x.textContent !== v) x.textContent = v;
      return x;
    };
    setText(".glo-twisty", hasKids ? "›" : "");
    setText(".glo-num", depth < 2 ? num : "·");
    setText(".glo-title-text", n.title);
    const badges = row.querySelector(".glo-badges") as HTMLElement;
    const syncBadge = (cls: string, value: string | undefined) => {
      let badge = badges.querySelector(`.${cls}`) as HTMLElement | null;
      if (value) {
        if (!badge) {
          badge = h(doc, "span", { class: cls });
          badges.append(badge);
        }
        if (badge.textContent !== value) badge.textContent = value;
      } else badge?.remove();
    };
    syncBadge("glo-period", n.period);
    syncBadge("glo-sec-ref", n.sectionRef);
    syncBadge("glo-evidence", n.evidenceType);
    const sum = row.querySelector(".glo-sum") as HTMLElement;
    const sumText = n.summary && n.summary !== n.title ? n.summary : "";
    if (sum.textContent !== sumText) {
      if (sumText && sum.hidden) {
        sum.classList.add("glo-sum-in");
        sum.addEventListener("animationend", () => sum.classList.remove("glo-sum-in"), {
          once: true,
        });
      }
      sum.textContent = sumText;
      sum.hidden = !sumText;
    }

    const rels = this.relationsOf(n.id);
    const sig = JSON.stringify([
      n.anchors,
      rels.map((r) => [r.dir, r.type, r.partner.id, r.partner.title, r.label]),
    ]);
    if (el.getAttribute("data-sig") === sig) return;
    el.setAttribute("data-sig", sig);
    const chips = row.querySelector(".glo-anchors") as HTMLElement;
    chips.textContent = "";
    for (const [index, a] of n.anchors.entries()) {
      const chip = h(doc, "span", {
        class: "glo-chip",
        text: anchorLabel(a),
        title: chipTitle(a),
      });
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        this.setCurrentChip({ id: n.id, index });
        this.callbacks.onSelect(n.id);
        this.callbacks.onJump(a);
      });
      chips.append(chip);
    }
    const box = row.querySelector(".glo-rels") as HTMLElement;
    box.textContent = "";
    for (const r of rels) {
      const chip = h(doc, "span", {
        class: "glo-rel",
        text: `${r.dir === "out" ? "→" : "←"} ${RELATION_LABELS[r.type]} · ${r.partner.title}`,
        title: r.label || "",
      });
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        this.reveal(r.partner.id);
      });
      box.append(chip);
    }
  }

  private relationsOf(id: string) {
    const o = this.outline;
    if (!o?.relations.length) return [];
    const nodes = new Map(flattenOutline(o).map((f) => [f.node.id, f.node]));
    const out: {
      dir: "in" | "out";
      type: keyof typeof RELATION_LABELS;
      label?: string;
      partner: OutlineNode;
    }[] = [];
    for (const r of o.relations) {
      const toNode = r.from === id ? nodes.get(r.to) : undefined;
      const fromNode = r.to === id ? nodes.get(r.from) : undefined;
      if (toNode)
        out.push({
          dir: "out",
          type: r.type,
          ...(r.label !== undefined ? { label: r.label } : {}),
          partner: toNode,
        });
      else if (fromNode)
        out.push({
          dir: "in",
          type: r.type,
          ...(r.label !== undefined ? { label: r.label } : {}),
          partner: fromNode,
        });
    }
    return out.slice(0, 4);
  }

  private visibleRow(id: string): HTMLElement | null {
    let el: HTMLElement | null = this.rows.get(id) || null;
    while (el) {
      let hidden = false;
      let p = el.parentElement;
      while (p && p !== this._body) {
        if (p.classList.contains("glo-node") && !p.classList.contains("glo-open")) hidden = true;
        p = p.parentElement;
      }
      if (!hidden) return el.querySelector(":scope > .glo-row");
      el = el.parentElement?.closest(".glo-node") as HTMLElement | null;
    }
    return null;
  }

  private hoverArcs(id: string, on: boolean): void {
    const arcs = this._body.querySelector(".glo-arcs");
    if (!arcs) return;
    arcs.classList.toggle("glo-focus", on);
    for (const el of Array.from(arcs.children)) {
      const hit = el.getAttribute("data-from") === id || el.getAttribute("data-to") === id;
      el.classList.toggle("glo-hot", on && hit);
      if (on && hit) {
        const other =
          el.getAttribute("data-from") === id
            ? el.getAttribute("data-to")
            : el.getAttribute("data-from");
        if (other) this.rows.get(other)?.classList.add("glo-related");
      }
    }
    if (!on) for (const el of this.rows.values()) el.classList.remove("glo-related");
  }
}
