/**
 * 设置页「网络搜索」区块。
 */
import type { Settings } from "../../core/platform/config";
import { Dropdown } from "../ui";
import { Field, type SetSetting, type SettingsGroup } from "./controls";

const SEARCH_ENGINES: readonly Settings["searchEngine"][] = [
  "deepseek",
  "duckduckgo",
  "tavily",
  "brave",
  "searxng",
];

function isSearchEngine(value: string): value is Settings["searchEngine"] {
  return SEARCH_ENGINES.some((engine) => engine === value);
}

export interface WebSearchSectionProps {
  query: string;
  group: SettingsGroup;
  settings: Settings;
  set: SetSetting;
}

export function WebSearchSection({ query, group, settings: s, set }: WebSearchSectionProps) {
  return (
    <section hidden={!query && group !== "external"}>
      <h2>网络搜索</h2>
      <Field
        label="搜索引擎"
        hint="DeepSeek 搜索使用同一个 API Key，按次计费（约 $0.75 / 千次成功请求）；失败或未配置 Key 时自动回退到 DuckDuckGo"
      >
        <Dropdown
          value={s.searchEngine}
          onChange={(v) => {
            if (isSearchEngine(v)) set("searchEngine", v);
          }}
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
          onChange={(v) => set("fetchEngine", v === "deepseek" ? "deepseek" : "local")}
          options={[
            { value: "deepseek", label: "DeepSeek Fetch（失败时回退本地）" },
            { value: "local", label: "本地抓取" },
          ]}
        />
      </Field>
    </section>
  );
}
