/**
 * 设置页「对话与回答」区块。
 */
import type { Settings } from "../../core/platform/config";
import { Field, Toggle, type SetSetting, type SettingsGroup } from "./controls";

export interface ChatSectionProps {
  query: string;
  group: SettingsGroup;
  settings: Settings;
  set: SetSetting;
}

export function ChatSection({ query, group, settings: s, set }: ChatSectionProps) {
  return (
    <section hidden={!query && group !== "chat"}>
      <h2>对话与回答</h2>
      <Field
        label="输入补全"
        hint="停顿 600 毫秒后，将未发送草稿的末尾、文献标题与摘要、最近对话文本发给当前 API 模型，可能产生费用。CLI 模型不启用。"
      >
        <Toggle
          checked={s.inputPrediction}
          onChange={(v) => set("inputPrediction", v)}
          label="预测聊天问题"
        />
      </Field>
      <Field label="回答语言">
        <input
          value={s.replyLanguage}
          onInput={(e) => set("replyLanguage", (e.target as HTMLInputElement).value)}
        />
      </Field>
      <Field label="翻译目标语言">
        <input
          value={s.targetLanguage}
          onInput={(e) => set("targetLanguage", (e.target as HTMLInputElement).value)}
        />
      </Field>
      <Field
        label="单次读取字符上限"
        hint="渐进式披露：Agent 每次读取论文 / 网页的最大字符数（1000–50000）"
      >
        <input
          type="number"
          min={1000}
          max={50000}
          step={1000}
          value={s.maxReadChars}
          onInput={(e) => set("maxReadChars", Number((e.target as HTMLInputElement).value))}
        />
      </Field>
      <Field label="自定义系统提示词" hint="追加到 Agent 的系统提示词末尾（CLI 模型同样生效）">
        <textarea
          rows={4}
          value={s.customSystemPrompt}
          onInput={(e) => set("customSystemPrompt", (e.target as HTMLTextAreaElement).value)}
        />
      </Field>
    </section>
  );
}
