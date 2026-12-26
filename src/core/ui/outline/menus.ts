/**
 * 文章脉络侧栏的下拉菜单渲染/定位模块（模型选择、思考强度、菜单定位）。
 */
import { refreshAgyModels } from "../../agents/agy";
import { getSettings, saveSettings } from "../../config";
import { globalEvents } from "../../events";
import { listModels, type ModelInfo } from "../../llm";
import { h } from "../dom";

const THINKING_SHORT_LABELS: Record<string, string> = {
  off: "关闭",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "很高",
  max: "最大",
};

const THINKING_MENU_LABELS: Record<string, string> = {
  ...THINKING_SHORT_LABELS,
  medium: "中（默认）",
};

/** 将菜单定位到锚点按钮下方（或空间不足时置于上方）。 */
export function positionOutlineMenu(
  win: Window,
  gutter: HTMLElement,
  menu: HTMLElement,
  anchor: HTMLElement,
  minWidth = 220,
  offset: { x: number; y: number } = { x: 0, y: 0 },
): void {
  const r = anchor.getBoundingClientRect();
  const g = gutter.getBoundingClientRect();
  const W = win.innerWidth;
  const H = win.innerHeight;
  const width = Math.max(minWidth, Math.round(g.width - 12));
  const left = Math.max(6, Math.min(Math.round(offset.x + g.left + 6), W - width - 6));
  menu.style.width = `${width}px`;
  menu.style.left = `${left}px`;
  menu.hidden = false;
  const mh = Math.min(300, menu.scrollHeight || 220);
  const bottom = offset.y + r.bottom;
  const topEdge = offset.y + r.top;
  const below = H - bottom - 8;
  const top =
    below >= mh || topEdge < below
      ? Math.round(bottom + 4)
      : Math.max(8, Math.round(topEdge - mh - 4));
  menu.style.top = `${top}px`;
}

export function createModelControls(
  doc: Document,
  opts: {
    streaming: boolean;
    onModel: () => void;
    onThinking: (model: ModelInfo | undefined) => void;
  },
): HTMLElement {
  const s = getSettings();
  const effectiveModel = s.outlineModel || s.quickModel;
  const curModel = listModels().find((m) => m.id === effectiveModel);
  const displayName = curModel?.name || effectiveModel || "选择模型";
  const modelBtn = h(
    doc,
    "button",
    {
      class: "glo-model-btn",
      title: opts.streaming
        ? "分析中，暂时无法切换模型"
        : `脉络分析模型：${displayName}（${effectiveModel}）· 点击切换`,
      ...(opts.streaming ? { disabled: "true" } : {}),
    },
    [
      h(doc, "span", { class: "glo-model-label", text: displayName }),
      h(doc, "span", { class: "glo-caret", text: "▾" }),
    ],
  );
  modelBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    opts.onModel();
  });

  let effortEl: HTMLElement;
  if (curModel?.thinkingLevels.length === 0) {
    effortEl = h(doc, "span", {
      class: "glo-effort-fixed",
      title: "该模型思考档位固定，运行时自动省略 effort 参数",
      text: "固定",
    });
  } else {
    const thinkLabel = THINKING_SHORT_LABELS[s.outlineThinking] || s.outlineThinking || "中";
    const btn = h(
      doc,
      "button",
      {
        class: "glo-effort-btn",
        title: opts.streaming
          ? "分析中，暂时无法切换思考强度"
          : `脉络思考强度：${thinkLabel}（点击切换）`,
        ...(opts.streaming ? { disabled: "true" } : {}),
      },
      [
        h(doc, "span", { text: `思考: ${thinkLabel}` }),
        h(doc, "span", { class: "glo-caret", text: "▾" }),
      ],
    );
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      opts.onThinking(curModel);
    });
    effortEl = btn;
  }

  return h(doc, "div", { class: "glo-menu-controls" }, [modelBtn, effortEl]);
}

/** 填充模型选择菜单 DOM。 */
export function populateModelMenu(
  doc: Document,
  menu: HTMLElement,
  opts: {
    closeMenu: () => void;
    reopenMenu: () => void;
  },
): void {
  const s = getSettings();
  const models = listModels();
  const quick = models.find((m) => m.id === s.quickModel);
  menu.textContent = "";

  const addOpt = (value: string, label: string, selected: boolean, note?: string) => {
    const btn = h(doc, "button", { class: `glo-menu-opt${selected ? " selected" : ""}` }, [
      h(doc, "span", { class: "glo-menu-label", text: label }),
      ...(note ? [h(doc, "span", { class: "glo-menu-note", text: note })] : []),
    ]);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      saveSettings({ outlineModel: value });
      globalEvents.emit({ type: "settings-changed" });
      opts.closeMenu();
    });
    menu.append(btn);
  };

  addOpt("", "跟随翻译 / 标题模型", !s.outlineModel, quick ? quick.name : s.quickModel);

  const groups = new Map<string, ModelInfo[]>();
  for (const m of models) {
    let list = groups.get(m.group);
    if (!list) {
      list = [];
      groups.set(m.group, list);
    }
    list.push(m);
  }
  for (const [group, list] of groups) {
    menu.append(h(doc, "div", { class: "glo-menu-group", text: group }));
    for (const m of list) {
      const short = m.name.startsWith(`${group} · `) ? m.name.slice(group.length + 3) : m.name;
      const effortHint =
        m.source === "deepseek"
          ? undefined
          : m.thinkingLevels.length
            ? m.thinkingLevels.join("/")
            : "固定";
      addOpt(m.id, short, s.outlineModel === m.id, effortHint);
    }
  }
  if (s.outlineModel && !models.some((m) => m.id === s.outlineModel)) {
    menu.append(h(doc, "div", { class: "glo-menu-group", text: "当前配置（未启用来源）" }));
    addOpt(s.outlineModel, s.outlineModel, true);
  }

  menu.append(h(doc, "div", { class: "glo-menu-sep" }));
  if (s.cliAgyEnabled) {
    const syncBtn = h(doc, "button", { class: "glo-menu-opt" }, [
      h(doc, "span", { class: "glo-menu-label", text: "↻ 刷新 Antigravity 模型列表" }),
    ]);
    syncBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      syncBtn.setAttribute("disabled", "true");
      (syncBtn.firstElementChild as HTMLElement).textContent = "同步中…";
      void refreshAgyModels()
        .then(() => opts.reopenMenu())
        .catch((err) => {
          (syncBtn.firstElementChild as HTMLElement).textContent =
            `同步失败：${err?.message || err}`;
        });
    });
    menu.append(syncBtn);
  }
  const cfgBtn = h(doc, "button", { class: "glo-menu-opt" }, [
    h(doc, "span", { class: "glo-menu-label", text: "⚙ 管理模型来源与设置…" }),
  ]);
  cfgBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    opts.closeMenu();
    (Zotero as any).Gloss?.openSettings?.();
  });
  menu.append(cfgBtn);
}

/** 填充思考强度选择菜单 DOM。 */
export function populateThinkingMenu(
  doc: Document,
  menu: HTMLElement,
  curModel: ModelInfo | undefined,
  closeMenu: () => void,
): void {
  const s = getSettings();
  const levels = curModel?.thinkingLevels?.length
    ? ["off", ...curModel.thinkingLevels.filter((l) => l !== "off")]
    : ["off", "low", "medium", "high"];
  menu.textContent = "";
  for (const l of levels) {
    const btn = h(
      doc,
      "button",
      { class: `glo-menu-opt${s.outlineThinking === l ? " selected" : ""}` },
      [h(doc, "span", { class: "glo-menu-label", text: THINKING_MENU_LABELS[l] || l })],
    );
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      saveSettings({ outlineThinking: l });
      globalEvents.emit({ type: "settings-changed" });
      closeMenu();
    });
    menu.append(btn);
  }
}
