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

const builtinIds = ["deepseek-flash", "deepseek-v4-pro"];

/** 判断 API 地址是否为默认官方地址（含留空、空白、大小写与尾斜杠）。 */
export function isDefaultApiUrl(baseUrl: string | undefined): boolean {
  const url = String(baseUrl || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
  return !url || url === DEFAULT_API_URL;
}

// 自定义网关未选模型时保留空目录。
export function apiCatalog(s: ApiSettings): { ids: readonly string[]; builtin: boolean } {
  const ids = apiModelIds(s.extraModels);
  const builtin = !ids.length && isDefaultApiUrl(s.baseUrl);
  return { ids: builtin ? builtinIds : ids, builtin };
}

export function resolveApiDefault(id: string, s: ApiSettings, preferred = ""): string {
  if (isCliId(id)) return id;
  const { ids } = apiCatalog(s);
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
