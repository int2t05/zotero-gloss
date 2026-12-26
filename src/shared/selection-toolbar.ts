// 划词浮条可独立于侧栏加载，变量仅挂在各自的插件容器上。
export const TOOLBAR_STYLE = `
  --gl-toolbar-size: 28px;
  --gl-toolbar-font: 12px;
  --gl-toolbar-radius: var(--gl-r-sm, 6px);
  --gl-toolbar-gap: 4px;
  --gl-toolbar-padding: 6px;
  --gl-toolbar-hover: var(--fill-quarternary, rgba(127, 127, 127, 0.16));
`;

export interface QuickAction {
  id: string;
  label: string;
  /** Prompt template; {text} is replaced with the selected text. */
  prompt: string;
  /** "translate" runs a fast tool-less call; "agent" runs in the paper session. */
  mode: "translate" | "agent";
}

export const DEFAULT_QUICK_ACTIONS: QuickAction[] = [
  { id: "translate", label: "翻译", mode: "translate", prompt: "" },
  {
    id: "explain",
    label: "解释",
    mode: "agent",
    prompt:
      "请结合论文上下文解释下面这段内容（必要时查阅论文其他部分），说明其含义、作用以及涉及的关键概念：\n\n{text}",
  },
  {
    id: "summarize",
    label: "总结",
    mode: "agent",
    prompt: "请用简洁的要点总结下面这段内容的核心意思：\n\n{text}",
  },
];

export function normalizeQuickActions(list: unknown): QuickAction[] {
  if (Array.isArray(list) && list.length) {
    return list
      .filter((a) => a && typeof a === "object")
      .map((a, i) => ({
        id: String(a.id || `custom${i}`),
        label: String(a.label || ""),
        prompt: String(a.prompt || ""),
        mode: a.mode === "translate" ? "translate" : "agent",
      }));
  }
  return DEFAULT_QUICK_ACTIONS;
}

type SelectionButton = {
  label: string;
  title: string;
  action: QuickAction | "ask" | "annotate" | "more" | "quote" | "back";
};

/** 名称为空或缺少对话提示词的操作仅保留在设置中供继续编辑，不生成按钮。 */
export function selectionToolbar(actions: readonly QuickAction[]): {
  primary: SelectionButton[];
  more: SelectionButton[];
} {
  const buttons = actions
    .filter((a) => a.label.trim() && (a.mode === "translate" || a.prompt.trim()))
    .map((action) => ({
      action,
      label: action.label,
      title: action.prompt.slice(0, 80) || "翻译选中文字",
    }));
  return {
    primary: [
      ...buttons.slice(0, 1),
      { action: "ask", label: "问 AI", title: "针对选中文字提问" },
      { action: "annotate", label: "批注", title: "高亮、下划线、评论与标签" },
      { action: "more", label: "更多", title: "更多操作" },
    ],
    more: [
      ...buttons.slice(1),
      { action: "quote", label: "引用", title: "引用到 AI 对话栏" },
      { action: "back", label: "返回", title: "返回常用操作" },
    ],
  };
}
