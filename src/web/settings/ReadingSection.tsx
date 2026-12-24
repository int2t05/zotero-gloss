/**
 * 设置页「阅读与回答 / 文章脉络 / 网络搜索 / 批注与颜色 / 划词操作」区块。
 */
import type { GlossApi } from "../../shared/protocol";
import { colorRoles } from "../../shared/reading-colors";
import {
  normalizeQuickActions,
  selectionToolbar,
  TOOLBAR_STYLE,
} from "../../shared/selection-toolbar";
import { Dropdown } from "../ui";
import { Field, Toggle } from "./controls";

export interface ReadingSectionProps {
  query: string;
  group: string;
  settings: any;
  palette: Record<string, string>;
  actions: any[];
  set: (key: string, value: any) => void;
  setAction: (index: number, patch: any) => void;
  reset: (name: keyof ReturnType<GlossApi["readingDefaults"]>) => void;
}

export function ReadingSection({
  query,
  group,
  settings: s,
  palette,
  actions,
  set,
  setAction,
  reset,
}: ReadingSectionProps) {
  const toolbar = selectionToolbar(actions.length ? normalizeQuickActions(actions) : []);
  const moveAction = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= actions.length) return;
    const next = [...actions];
    const [item] = next.splice(index, 1);
    next.splice(nextIndex, 0, item);
    set("quickActions", next);
  };

  return (
    <>
      <section hidden={!query && group !== "阅读"}>
        <h2>阅读模式</h2>
        <Field label="正文排版" hint="专注模式收起作者单位和出版信息，点击可展开。">
          <Dropdown
            value={s.readingStyle}
            onChange={(v) => set("readingStyle", v)}
            options={[
              { value: "original", label: "Zotero 原始" },
              { value: "enhanced", label: "增强" },
              { value: "focus", label: "专注" },
            ]}
          />
        </Field>
        {s.readingStyle !== "original" && (
          <>
            {(
              [
                ["readingSize", "字号", 12, 26, "px"],
                ["readingLeading", "行距", 130, 220, "%"],
                ["readingSpacing", "段距", 0, 36, "px"],
                ["readingWidth", "正文宽度", 480, 1080, "px"],
              ] as const
            ).map(([key, label, min, max, unit]) => (
              <Field label={label}>
                <input
                  type="range"
                  min={min}
                  max={max}
                  value={s[key]}
                  onInput={(e) => set(key, Number(e.currentTarget.value))}
                />{" "}
                {s[key]}
                {unit}
              </Field>
            ))}
            <div
              style={{
                fontSize: s.readingSize,
                lineHeight: s.readingLeading / 100,
                maxWidth: s.readingWidth,
                marginBlock: s.readingSpacing,
              }}
            >
              <strong>1. Introduction</strong>
              <div style={{ marginTop: s.readingSpacing }}>
                正文预览 · Reading a paper in context.
              </div>
            </div>
          </>
        )}
        <button type="button" onClick={() => reset("layout")}>
          恢复默认排版
        </button>
      </section>

      <section hidden={!query && group !== "阅读"}>
        <h2>阅读与回答</h2>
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
        <Field
          label="自动生成会话结论"
          hint="每轮对话结束后用「翻译 / 结论模型」总结结论，显示在「正文与批注 → 结论」且供其他文章的会话查阅；不会静默覆盖工具 / Agent 记录的结论"
        >
          <Toggle checked={!!s.autoConclusion} onChange={(v) => set("autoConclusion", v)} />
        </Field>
        <Field label="自定义系统提示词" hint="追加到 Agent 的系统提示词末尾（CLI 模型同样生效）">
          <textarea
            rows={4}
            value={s.customSystemPrompt}
            onInput={(e) => set("customSystemPrompt", (e.target as HTMLTextAreaElement).value)}
          />
        </Field>
      </section>

      <section hidden={!query && group !== "阅读"}>
        <h2>文章脉络</h2>
        <div class="hint top">
          阅读器侧边常驻一个悬浮的脉络导航，点击「生成文章脉络」后才会分析该论文（背景 → 问题 →
          相关工作 → Gap → 方法 → 实验 → 结果 →
          结论；综述梳理发展脉络与研究分支），结果会缓存。分析所用模型在「模型分配」中设置。
        </div>
        <Field label="停靠位置">
          <Dropdown
            value={s.outlineSide}
            onChange={(v) => set("outlineSide", v)}
            options={[
              { value: "left", label: "左侧" },
              { value: "right", label: "右侧" },
              { value: "floating", label: "悬浮" },
            ]}
          />
        </Field>
        <Field
          label="展开脉络导航"
          hint="关闭则收起为边缘的小标签；也可以用导航上的 ‹ 按钮或阅读器工具栏的脉络按钮切换"
        >
          <Toggle checked={!!s.outlineVisible} onChange={(v) => set("outlineVisible", v)} />
        </Field>
        <button type="button" onClick={() => reset("outline")}>
          复位脉络位置与宽度
        </button>
      </section>

      <section hidden={!query && group !== "网络搜索"}>
        <h2>网络搜索</h2>
        <Field
          label="搜索引擎"
          hint="DeepSeek 搜索使用同一个 API Key，按次计费（约 $0.75 / 千次成功请求）；失败或未配置 Key 时自动回退到 DuckDuckGo"
        >
          <Dropdown
            value={s.searchEngine}
            onChange={(v) => set("searchEngine", v)}
            options={[
              { value: "deepseek", label: "DeepSeek 搜索（推荐）" },
              { value: "duckduckgo", label: "DuckDuckGo（免费）" },
              { value: "tavily", label: "Tavily" },
              { value: "brave", label: "Brave Search" },
              { value: "searxng", label: "SearXNG（自建）" },
            ]}
          />
        </Field>
        {s.searchEngine === "tavily" && (
          <Field label="Tavily API Key">
            <input
              type="password"
              value={s.tavilyKey}
              onInput={(e) => set("tavilyKey", (e.target as HTMLInputElement).value.trim())}
            />
          </Field>
        )}
        {s.searchEngine === "brave" && (
          <Field label="Brave API Key">
            <input
              type="password"
              value={s.braveKey}
              onInput={(e) => set("braveKey", (e.target as HTMLInputElement).value.trim())}
            />
          </Field>
        )}
        {s.searchEngine === "searxng" && (
          <Field label="SearXNG 地址">
            <input
              value={s.searxngUrl}
              placeholder="https://searx.example.com"
              onInput={(e) => set("searxngUrl", (e.target as HTMLInputElement).value.trim())}
            />
          </Field>
        )}
        <Field
          label="网页读取"
          hint="DeepSeek Fetch 返回整理后的 Markdown（按次计费）；本地抓取免费但对动态网页效果较差"
        >
          <Dropdown
            value={s.fetchEngine}
            onChange={(v) => set("fetchEngine", v)}
            options={[
              { value: "deepseek", label: "DeepSeek Fetch（失败时回退本地）" },
              { value: "local", label: "本地抓取" },
            ]}
          />
        </Field>
      </section>

      <section hidden={!query && group !== "划词与批注"}>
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

      <section hidden={!query && group !== "划词与批注"}>
        <h2>划词操作</h2>
        <div class="hint top">
          对话操作可用 {"{text}"} 引用选区。翻译操作可指定术语、语气或格式，留空使用学术翻译。
        </div>
        <div class="gl-selection-preview" style={TOOLBAR_STYLE}>
          {(["primary", "more"] as const).map((group) => (
            <div class="row" key={group} data-group={group}>
              <span>{group === "primary" ? "常用" : "更多"}</span>
              {toolbar[group].map(({ label, title }, i) => (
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
              onChange={(v) => setAction(i, { mode: v })}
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
    </>
  );
}
