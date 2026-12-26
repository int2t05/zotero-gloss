/**
 * 设置页「划词操作」区块。
 */
import type { QuickAction } from "../../core/platform/config";
import type { GlossApi } from "../../shared/protocol";
import {
  normalizeQuickActions,
  selectionToolbar,
  TOOLBAR_STYLE,
} from "../../shared/selection-toolbar";
import { Dropdown } from "../ui";
import type { SetSetting, SettingsGroup } from "./controls";

export interface SelectionSectionProps {
  query: string;
  group: SettingsGroup;
  actions: QuickAction[];
  set: SetSetting;
  setAction: (index: number, patch: Partial<QuickAction>) => void;
  reset: (name: keyof ReturnType<GlossApi["readingDefaults"]>) => void;
}

export function SelectionSection({
  query,
  group,
  actions,
  set,
  setAction,
  reset,
}: SelectionSectionProps) {
  const toolbar = selectionToolbar(actions.length ? normalizeQuickActions(actions) : []);
  const moveAction = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= actions.length) return;
    const next = [...actions];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(nextIndex, 0, item);
    set("quickActions", next);
  };

  return (
    <section hidden={!query && group !== "annotation"}>
      <h2>划词操作</h2>
      <div class="hint top">
        对话操作可用 {"{text}"} 引用选区。翻译操作可指定术语、语气或格式，留空使用学术翻译。
      </div>
      <div class="gl-selection-preview" style={TOOLBAR_STYLE}>
        {(["primary", "more"] as const).map((slot) => (
          <div class="row" key={slot} data-group={slot}>
            <span>{slot === "primary" ? "常用" : "更多"}</span>
            {toolbar[slot].map(({ label, title }, i) => (
              <button type="button" key={i} title={title} disabled>
                {label}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div class="hint">
        {actions.length
          ? "首个有效操作显示在常用，其余收入更多。名称为空或缺少对话提示词的操作将被忽略。"
          : "当前仅显示固定按钮。可添加操作或恢复默认操作。"}
      </div>
      {actions.map((a, i) => (
        <div class="action" key={a.id}>
          <input
            class="a-label"
            value={a.label}
            onInput={(e) => setAction(i, { label: (e.target as HTMLInputElement).value })}
          />
          <Dropdown
            value={a.mode}
            onChange={(v) => setAction(i, { mode: v === "translate" ? "translate" : "agent" })}
            options={[
              { value: "agent", label: "Agent" },
              { value: "translate", label: "翻译" },
            ]}
          />
          <textarea
            rows={2}
            aria-label={a.label + "提示词"}
            value={a.prompt}
            placeholder={
              a.mode === "translate"
                ? "例如：保留专业缩写，首次出现时补充中文全称"
                : "提示词，包含 {text}"
            }
            onInput={(e) => setAction(i, { prompt: (e.target as HTMLTextAreaElement).value })}
          />
          <div class="action-ops">
            <button
              type="button"
              class="move-btn"
              title="上移"
              aria-label={`上移 ${a.label}`}
              disabled={i === 0}
              onClick={() => moveAction(i, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              class="move-btn"
              title="下移"
              aria-label={`下移 ${a.label}`}
              disabled={i === actions.length - 1}
              onClick={() => moveAction(i, 1)}
            >
              ↓
            </button>
            <button
              type="button"
              onClick={() =>
                actions.length === 1
                  ? reset("actions")
                  : set(
                      "quickActions",
                      actions.filter((_, j) => j !== i),
                    )
              }
            >
              {actions.length === 1 ? "恢复默认" : "删除"}
            </button>
          </div>
        </div>
      ))}
      <div class="row">
        <button
          type="button"
          onClick={() =>
            set("quickActions", [
              ...actions,
              { id: `custom${Date.now()}`, label: "新操作", mode: "agent", prompt: "{text}" },
            ])
          }
        >
          添加操作
        </button>
        <button type="button" onClick={() => reset("actions")}>
          恢复默认操作
        </button>
      </div>
    </section>
  );
}
