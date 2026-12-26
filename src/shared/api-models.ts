export const API_LABEL = "OpenAI 兼容 API";
export const DEFAULT_API_URL = "https://api.deepseek.com";

export function apiModelIds(raw: string): string[] {
  return [
    ...new Set(
      String(raw || "")
        .split(/[,\s]+/)
        .filter((id) => id && !/^(codex|agy|claude-code)(:|$)/.test(id)),
    ),
  ];
}

// 仅替换未选中的内置默认值，保留显式自定义 ID 和 CLI 会话。
export function resolveApiDefault(id: string, raw: string): string {
  if (id && id !== "deepseek-flash" && id !== "deepseek-v4-pro") return id;
  const ids = apiModelIds(raw);
  return ids.includes(id) ? id : (ids[0] ?? id);
}

export function resolveModelSettings<
  T extends { model: string; quickModel: string; outlineModel: string; extraModels: string },
>(s: T): T {
  return {
    ...s,
    model: resolveApiDefault(s.model, s.extraModels),
    quickModel: resolveApiDefault(s.quickModel, s.extraModels),
    outlineModel: s.outlineModel && resolveApiDefault(s.outlineModel, s.extraModels),
  };
}
