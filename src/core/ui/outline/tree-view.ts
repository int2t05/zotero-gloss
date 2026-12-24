/**
 * 按 Document 生命周期整体创建/销毁的文章脉络树视图（OutlineTreeView）。
 * 跨 Gecko docgroup 重建时直接销毁旧实例并在目标文档新建，
 * 从结构上消除逐字段手工清空引用的脆弱逻辑。
 */
import { ROLE_COLORS, SECTION_COLORS } from "../../../shared/reading-colors";
import {
  flattenOutline,
  outlineToMarkdown,
  RELATION_LABELS,
  type FiveCCheck,
  type OutlineAnchor,
  type OutlineNode,
  type OutlineSection,
  type PaperOutline,
} from "../../outline-schema";
import { h } from "../dom";
import { makeSvgEl } from "../outline-svg";
import { anchorLabel } from "./geometry-helpers";

export interface TreeViewCallbacks {
  getExpandedSet(paperKey: string): Set<string>;
  getSeenSet(paperKey: string): Set<string>;
  getActiveId(): string | null;
  onSelect(id: string): void;
  onJump(anchor: OutlineAnchor, rowEl: HTMLElement, color: string): void;
  onCopy(button: HTMLElement, text: string): void;
  scheduleFrame(cb: () => void): number;
  cancelFrame(id: number): void;
}

export class OutlineTreeView {
  readonly doc: Document;
  private callbacks: TreeViewCallbacks;
  private _body: HTMLElement;
  private tree: HTMLElement | null = null;
  private metaBox: HTMLElement | null = null;
  private treeKey = "";
  private outline: PaperOutline | null = null;
  private colors: Record<string, string> = {};
  private rows = new Map<string, HTMLElement>();
  private nodeData = new Map<string, OutlineNode>();
  private openCards = new Set<string>();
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

  getNode(id: string): OutlineNode | undefined {
    return this.nodeData.get(id);
  }

  getRow(id: string): HTMLElement | undefined {
    return this.rows.get(id);
  }

  getNodeSection(id: string): string {
    return this.rows.get(id)?.getAttribute("data-section") || "";
  }

  getChipElements(nodeId: string): NodeListOf<Element> | undefined {
    return this.rows.get(nodeId)?.querySelectorAll(".glo-chip");
  }

  /** 按颜色角色键读取当前调色板颜色，缺失时回退默认值。 */
  private lookupColor(key: string | undefined, fallback: string): string {
    return (key ? this.colors[key] : undefined) || fallback;
  }

  /** 计算节点代表色：摘要角色按角色着色，其余按章节着色。 */
  colorOf(id: string): string {
    const section = this.getNodeSection(id);
    const n = this.nodeData.get(id);
    const roleKey = section === "abstract" && n ? ROLE_COLORS[n.title] : undefined;
    const purple = this.colors["purple"] || "";
    return this.lookupColor(roleKey ?? SECTION_COLORS[section], purple);
  }

  /** 增量同步脉络树 DOM（流式追加新节点时触发增长动画）。 */
  reconcile(pk: string, o: PaperOutline, colors: Record<string, string>, streaming: boolean): void {
    this.outline = o;
    this.colors = colors;
    if (this.treeKey !== pk || !this.tree) {
      this.rows.clear();
      this.openCards.clear();
      this._body = h(this.doc, "div", { class: "glo-body" });
      this.tree = h(this.doc, "div", { class: "glo-tree" });
      this.metaBox = h(this.doc, "div", { class: "glo-meta-cards" });
      this._body.append(this.tree, this.metaBox);
      this.treeKey = pk;
    }
    this.nodeData.clear();
    for (const f of flattenOutline(o)) this.nodeData.set(f.node.id, f.node);
    this.tree.classList.toggle("glo-has-arcs", o.relations.length > 0);
    this.reconcileList(pk, this.tree, o.sections, 0, "", "", streaming);
    this.renderMetaCards(o);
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
    this.rows.clear();
    this.nodeData.clear();
    this.openCards.clear();
    this.tree = null;
    this.metaBox = null;
    this.treeKey = "";
  }

  /** 同步高亮选中态。 */
  applyActive(activeId: string | null): void {
    for (const [id, el] of this.rows) el.classList.toggle("glo-active", id === activeId);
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
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    el.classList.remove("glo-flash");
    void el.offsetWidth;
    el.classList.add("glo-flash");
    this.callbacks.onSelect(id);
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
        class: `glo-arc glo-rel-${r.type}`,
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
          class: `glo-arc-dot glo-rel-${r.type}`,
          "data-from": r.from,
          "data-to": r.to,
        }),
      );
    }
  }

  destroy(): void {
    this.cancelArcsFrame();
    this.rows.clear();
    this.nodeData.clear();
    this.openCards.clear();
    this.outline = null;
    this.tree = null;
    this.metaBox = null;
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
      this.updateNode(el, n, depth, num, section, expanded);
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
      this.callbacks.onSelect(id);
      if (n.children.length && !this.callbacks.getExpandedSet(this.treeKey).has(id))
        this.setOpen(id, true);
      const a = n.anchors.find((x) => x.quote || x.figure) || n.anchors[0];
      if (a) this.callbacks.onJump(a, row, this.colorOf(id));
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
    section: string,
    expanded: Set<string>,
  ): void {
    const doc = this.doc;
    const hasKids = n.children.length > 0;
    el.classList.toggle("glo-has-kids", hasKids);
    el.classList.toggle("glo-open", expanded.has(n.id));
    if (depth === 0) {
      el.style.setProperty("--sec", this.lookupColor(SECTION_COLORS[section], "var(--glo-accent)"));
    } else if (section === "abstract" && depth === 1) {
      el.style.setProperty("--role", this.lookupColor(ROLE_COLORS[n.title], "var(--glo-faint)"));
    }
    const row = el.firstElementChild as HTMLElement;
    const setText = (sel: string, v: string) => {
      const x = row.querySelector(sel) as HTMLElement;
      if (x.textContent !== v) x.textContent = v;
      return x;
    };
    setText(".glo-twisty", hasKids ? "›" : "");
    setText(".glo-num", depth < 2 ? num : "·");
    setText(".glo-title-text", n.title);
    const title = row.querySelector(".glo-title") as HTMLElement;
    const syncBadge = (cls: string, value: string | undefined) => {
      let badge = title.querySelector(`.${cls}`) as HTMLElement | null;
      if (value) {
        if (!badge) {
          badge = h(doc, "span", { class: cls });
          title.append(badge);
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
    for (const a of n.anchors) {
      const chip = h(doc, "span", {
        class: "glo-chip",
        text: anchorLabel(a),
        title: a.quote ? `“${a.quote}”` : a.caption || `第 ${a.page} 页`,
      });
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        this.callbacks.onSelect(n.id);
        this.callbacks.onJump(a, row, this.colorOf(n.id));
      });
      chips.append(chip);
    }
    const box = row.querySelector(".glo-rels") as HTMLElement;
    box.textContent = "";
    for (const r of rels) {
      const chip = h(doc, "span", {
        class: `glo-rel glo-rel-${r.type}`,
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

  /** 在脉络树下方原地渲染综述核查卡、必读原文献清单与研究精读核查卡。 */
  private renderMetaCards(o: PaperOutline): void {
    const box = this.metaBox;
    if (!box) return;
    const doc = this.doc;
    const sig = JSON.stringify([
      o.surveyAudit ?? null,
      o.readingList ?? null,
      o.readingCheck ?? null,
    ]);
    if (box.getAttribute("data-sig") === sig) return;
    box.setAttribute("data-sig", sig);
    box.textContent = "";

    const buildCard = (
      cardKey: string,
      extraClass: string,
      heading: string,
      content: HTMLElement,
    ) => {
      const card = h(doc, "div", { class: `glo-meta-card ${extraClass}` });
      if (this.openCards.has(cardKey)) card.classList.add("glo-meta-open");
      const head = h(doc, "button", { type: "button", class: "glo-meta-head" }, [
        h(doc, "span", { class: "glo-meta-chevron", text: "›" }),
        h(doc, "span", { class: "glo-meta-title", text: heading }),
      ]);
      head.addEventListener("click", () => {
        const next = !card.classList.contains("glo-meta-open");
        card.classList.toggle("glo-meta-open", next);
        if (next) this.openCards.add(cardKey);
        else this.openCards.delete(cardKey);
      });
      card.append(head, content);
      return card;
    };

    const appendKv = (parent: HTMLElement, label: string, value: string) => {
      parent.append(
        h(doc, "div", { class: "glo-meta-kv" }, [
          h(doc, "span", { class: "glo-meta-label", text: label }),
          h(doc, "span", { class: "glo-meta-value", text: value }),
        ]),
      );
    };

    if (o.surveyAudit) {
      const body = h(doc, "div", { class: "glo-meta-body" });
      appendKv(
        body,
        "综述类型",
        o.surveyAudit.reviewType === "systematic" ? "系统综述" : "叙述性综述",
      );
      if (o.surveyAudit.searchScope) appendKv(body, "检索口径", o.surveyAudit.searchScope);
      if (o.surveyAudit.biasNote) appendKv(body, "自引/局限提示", o.surveyAudit.biasNote);
      box.append(buildCard("surveyAudit", "glo-meta-audit", "综述方法学核查", body));
    }

    if (o.readingList?.length) {
      const body = h(doc, "div", { class: "glo-meta-body" });
      const list = h(doc, "div", { class: "glo-meta-list" });
      const priorityLabels = { high: "高", medium: "中", low: "低" } as const;
      for (const item of o.readingList) {
        list.append(
          h(doc, "div", { class: "glo-meta-item" }, [
            h(doc, "div", { class: "glo-meta-item-head" }, [
              h(doc, "span", {
                class: `glo-priority glo-priority-${item.priority}`,
                text: priorityLabels[item.priority],
              }),
              h(doc, "span", { class: "glo-meta-cite", text: item.citation }),
            ]),
            h(doc, "div", { class: "glo-meta-reason", text: item.reason }),
          ]),
        );
      }
      body.append(list);
      box.append(
        buildCard("readingList", "glo-meta-reading", `必读原文献 (${o.readingList.length})`, body),
      );
    }

    if (o.readingCheck) {
      const body = h(doc, "div", { class: "glo-meta-body" });
      const labels: Array<[keyof FiveCCheck, string]> = [
        ["category", "分类"],
        ["context", "背景"],
        ["correctness", "正确性"],
        ["contributions", "贡献"],
        ["clarity", "清晰度"],
      ];
      for (const [key, label] of labels) {
        const val = o.readingCheck.fiveC[key];
        if (val) appendKv(body, label, val);
      }
      if (o.readingCheck.sixQuestions.length) {
        const qList = h(doc, "div", { class: "glo-meta-questions" }, [
          h(doc, "div", { class: "glo-meta-label", text: "六问核查" }),
        ]);
        for (const q of o.readingCheck.sixQuestions) {
          qList.append(h(doc, "div", { class: "glo-meta-q", text: `· ${q}` }));
        }
        body.append(qList);
      }
      box.append(buildCard("readingCheck", "glo-meta-check", "精读核查", body));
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
