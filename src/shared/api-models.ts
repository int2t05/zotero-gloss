export const API_LABEL = "OpenAI 兼容 API";
export const DEFAULT_API_URL = "https://api.deepseek.com";

export function isCliId(id: string): boolean {
  return /^(codex|agy|claude-code)(:|$)/.test(id);
}

function apiModelIds(raw: string): string[] {
  return [
    ...new Set(
      String(raw || "")
        .split(/[,\s]+/)
        .filter((id) => id && !isCliId(id)),
    ),
  ];
}

interface ApiSettings {
  baseUrl: string;
  extraModels: string;
}

// null 表示使用内置目录，空数组表示网关尚未选择模型。
export function selectedApiIds(s: ApiSettings): string[] | null {
  const ids = apiModelIds(s.extraModels);
  const url = String(s.baseUrl || "")
    .trim()
    .replace(/\/+$/, "");
  return !ids.length && (!url || url === DEFAULT_API_URL) ? null : ids;
}

export function resolveApiDefault(id: string, s: ApiSettings, preferred = ""): string {
  if (isCliId(id)) return id;
  const ids = selectedApiIds(s) ?? ["deepseek-flash", "deepseek-v4-pro"];
  return ids.includes(id) ? id : ids.includes(preferred) ? preferred : (ids[0] ?? "");
}

export function resolveModelSettings<
  T extends ApiSettings & { model: string; quickModel: string; outlineModel: string },
>(s: T): T {
  return {
    ...s,
    model: resolveApiDefault(s.model, s),
    quickModel: resolveApiDefault(s.quickModel, s),
    outlineModel: s.outlineModel && resolveApiDefault(s.outlineModel, s),
  };
}
