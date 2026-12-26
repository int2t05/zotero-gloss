/**
 * 设置页「文章脉络」区块。
 */
import type { Settings } from "../../core/platform/config";
import type { GlossApi } from "../../shared/protocol";
import { Field, Toggle, type SetSetting, type SettingsGroup } from "./controls";

export interface OutlineSectionProps {
  query: string;
  group: SettingsGroup;
  settings: Settings;
  set: SetSetting;
  reset: (name: keyof ReturnType<GlossApi["readingDefaults"]>) => void;
}

export function OutlineSection({ query, group, settings: s, set, reset }: OutlineSectionProps) {
  return (
    <section hidden={!query && group !== "outline"}>
      <h2>文章脉络</h2>
      <div class="hint top">
        阅读器左侧边栏提供脉络导航，点击「生成文章脉络」后才会分析该论文（背景 → 问题 → 相关工作 →
        Gap → 方法 → 实验 → 结果 →
        结论；综述梳理发展脉络与研究分支），结果会缓存。分析所用模型在「模型分配」中设置。
      </div>
      <Field
        label="展开脉络导航"
        hint="关闭则收起为边缘的小标签；也可以用导航上的 ‹ 按钮或阅读器工具栏的脉络按钮切换"
      >
        <Toggle checked={!!s.outlineVisible} onChange={(v) => set("outlineVisible", v)} />
      </Field>
      <button type="button" onClick={() => reset("outline")}>
        复位脉络显示与宽度
      </button>
    </section>
  );
}
