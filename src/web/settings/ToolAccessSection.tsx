import { selectedWriteTools, writeToolLabels } from "../../shared/tool-access";
import type { Settings } from "../../core/platform/config";
import { Field, type SettingsGroup, type SetSetting } from "./controls";

export function ToolAccessSection({
  query,
  group,
  settings: s,
  set,
}: {
  query: string;
  group: SettingsGroup;
  settings: Settings;
  set: SetSetting;
}) {
  const selected = selectedWriteTools(s.writeTools);
  return (
    <section id="tool-access" hidden={!query && group !== "local"}>
      <h2>工具写入权限</h2>
      <Field
        label="Gloss 内置工具"
        hint="读取和页面跳转默认允许。写入权限会保存并立即应用于所有会话。本机访问、逐次确认、联网开关和批注归属限制仍然有效。"
      >
        <label class="toggle-row">
          <input
            type="checkbox"
            checked={s.turbo === true}
            onChange={(e) => set("turbo", e.currentTarget.checked)}
          />
          Turbo · 允许全部写入（含今后新增的写工具）
        </label>
      </Field>
      <Field label="单独授权" hint="关闭 Turbo 后按下方勾选执行。默认全部关闭。">
        {Object.entries(writeToolLabels).map(([name, label]) => (
          <div key={name}>
            <label class="toggle-row">
              <input
                type="checkbox"
                value={name}
                disabled={s.turbo === true}
                checked={selected.includes(name)}
                onChange={(e) =>
                  set(
                    "writeTools",
                    (e.currentTarget.checked
                      ? [...selected, name]
                      : selected.filter((n) => n !== name)
                    ).join(","),
                  )
                }
              />
              {label}（{name}）
            </label>
          </div>
        ))}
      </Field>
    </section>
  );
}
