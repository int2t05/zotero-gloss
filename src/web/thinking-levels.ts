/**
 * 思考强度档位标签与顺序（聊天页与设置页单一真源）。
 */
export const LEVEL_LABELS: Record<string, string> = {
  off: "关闭思考",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "很高",
  max: "最大",
};

export const LEVEL_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
