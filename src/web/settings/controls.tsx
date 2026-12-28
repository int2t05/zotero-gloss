/**
 * 设置页基础控件与格式化/列表解析辅助函数。
 */
import type { ComponentChildren } from "preact";
import type { Settings } from "../../core/platform/config";
import type { ModelInfo } from "../../core/runtime/llm";
import type { SETTINGS_GROUPS } from "../../shared/settings-groups";
import type { DropdownOption } from "../ui";

export type SettingsGroup = (typeof SETTINGS_GROUPS)[number]["id"];
export type SetSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => void;
export type Status = { ok: boolean; text: string } | null;

export function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e && e.message) return String(e.message);
  return String(e);
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <div class="field">
      <span class="label">{label}</span>
      <div class="control">
        {children}
        {hint && <div class="hint">{hint}</div>}
      </div>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
}) {
  return (
    <span class="toggle-row">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
      />
      {label && <span>{label}</span>}
    </span>
  );
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function modelOptions(
  models: ModelInfo[],
  extra: DropdownOption[] = [],
  current?: string,
): DropdownOption[] {
  const opts: DropdownOption[] = [
    ...extra,
    ...models.map(
      (m): DropdownOption => ({
        value: m.id,
        label: m.name,
        ...(m.id === m.name ? {} : { note: m.id }),
        group: m.group,
      }),
    ),
  ];
  if (current && !opts.some((o) => o.value === current)) {
    opts.push({ value: current, label: current, note: "未启用的来源", group: "其他" });
  }
  return opts;
}

export function parseJsonList<T = unknown>(raw: string | undefined): T[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function splitIds(raw: string | undefined): string[] {
  return String(raw || "")
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}
