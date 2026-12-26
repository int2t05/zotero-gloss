/**
 * 设置页「批注与颜色」区块。
 */
import type { Settings } from "../../core/platform/config";
import type { GlossApi } from "../../shared/protocol";
import { colorRoles } from "../../shared/reading-colors";
import { Field, type SetSetting, type SettingsGroup } from "./controls";

export interface AnnotationSectionProps {
  query: string;
  group: SettingsGroup;
  settings: Settings;
  palette: Record<string, string>;
  set: SetSetting;
  reset: (name: keyof ReturnType<GlossApi["readingDefaults"]>) => void;
}

export function AnnotationSection({
  query,
  group,
  settings: s,
  palette,
  set,
  reset,
}: AnnotationSectionProps) {
  return (
    <section hidden={!query && group !== "annotation"}>
      <h2>批注与颜色</h2>
      <div class="row" style={{ flexWrap: "wrap" }}>
        {Object.entries(colorRoles).map(([key, role]) => (
          <label>
            <input
              type="color"
              value={palette[key]}
              onInput={(e) =>
                set("readingColors", JSON.stringify({ ...palette, [key]: e.currentTarget.value }))
              }
            />{" "}
            {role}
          </label>
        ))}
        <button type="button" onClick={() => reset("annotations")}>
          恢复批注与颜色默认值
        </button>
      </div>
      <Field label="AI 批注颜色">
        <input
          type="color"
          value={s.annotationColor}
          onInput={(e) => set("annotationColor", (e.target as HTMLInputElement).value)}
        />
      </Field>
      <Field label="AI 批注标签" hint="AI 创建的批注会加上此标签，便于筛选（留空则不加）">
        <input
          value={s.annotationTag}
          onInput={(e) => set("annotationTag", (e.target as HTMLInputElement).value)}
        />
      </Field>
    </section>
  );
}
