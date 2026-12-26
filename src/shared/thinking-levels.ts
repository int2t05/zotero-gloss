/**
 * 思考强度档位标签与顺序（聊天页、设置页与脉络菜单单一真源）。
 */
export const LEVEL_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export const LEVEL_LABELS: Record<string, string> = {
  off: "关闭思考",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "很高",
  max: "最大",
};

export const THINKING_SHORT_LABELS: Record<string, string> = {
  ...LEVEL_LABELS,
  off: "关闭",
};

export const THINKING_MENU_LABELS: Record<string, string> = {
  ...THINKING_SHORT_LABELS,
  medium: "中（默认）",
};
