/**
 * 设置页薄外壳：管理加载/自动保存、搜索过滤、6 组导航与分模块 Section 装配。
 */
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { QuickAction, Settings, WebMcpConfig } from "../core/platform/config";
import type { ModelInfo } from "../core/runtime/llm";
import { readingColors } from "../shared/reading-colors";
import { clone, getApi, subscribe } from "./api";
import { AnnotationSection } from "./settings/AnnotationSection";
import { ChatSection } from "./settings/ChatSection";
import { errText, type SetSetting, type SettingsGroup, type Status } from "./settings/controls";
import { ToolAccessSection } from "./settings/ToolAccessSection";
import { LocalToolsSection } from "./settings/LocalToolsSection";
import { MinerSection } from "./settings/MinerSection";
import { ModelsSection } from "./settings/ModelsSection";
import { OutlineSection } from "./settings/OutlineSection";
import { SelectionSection } from "./settings/SelectionSection";
import { WebMcpSection } from "./settings/WebMcpSection";
import { WebSearchSection } from "./settings/WebSearchSection";
import { WorkspaceSection } from "./settings/WorkspaceSection";

const api = getApi();

const SETTINGS_GROUPS: readonly { id: SettingsGroup; label: string }[] = [
  { id: "models", label: "模型与引擎" },
  { id: "chat", label: "对话与记忆" },
  { id: "outline", label: "文章脉络" },
  { id: "annotation", label: "划词与批注" },
  { id: "external", label: "外部增强" },
  { id: "local", label: "工具权限与工作区" },
];

/** next 中与基线不同的设置项；基线缺失的项视为已改动。 */
function changedSettings(baseline: string, next: Settings): Partial<Settings> {
  const saved = JSON.parse(baseline) as Partial<Settings>;
  return Object.fromEntries(
    Object.entries(next).filter(
      ([k, v]) => JSON.stringify(v) !== JSON.stringify(saved[k as keyof Settings]),
    ),
  );
}

function App() {
  const [s, setS] = useState<Settings>(() => clone(api.getSettings("draft")));
  const [group, setGroup] = useState<SettingsGroup>("models");
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [panelMsg, setPanelMsg] = useState<Record<string, Status>>({});
  const [search, setSearch] = useState("");
  const [filterRev, setFilterRev] = useState(0);
  // MCP 更改需显式提交，避免自动保存尚未输入完整的地址或认证值。
  const [mcp, setMcp] = useState<WebMcpConfig>(() => clone(api.getWebMcpDraft()));
  const [dirty, setDirty] = useState(false);

  const query = search.trim().toLowerCase();
  const palette = readingColors(s.readingColors);

  useEffect(() => {
    const theme = window.matchMedia("(prefers-color-scheme: dark)");
    const syncTheme = () =>
      document.documentElement.toggleAttribute("data-dark", window.matchMedia(theme.media).matches);
    syncTheme();
    theme.addEventListener("change", syncTheme);
    window.addEventListener("focus", syncTheme);
    return () => {
      window.removeEventListener("focus", syncTheme);
      theme.removeEventListener("change", syncTheme);
    };
  }, []);

  useEffect(() => {
    for (const section of Array.from(document.querySelectorAll(".page > section"))) {
      const title = section.querySelector("h2")?.textContent || "";
      const match = (el: Element) => (el.textContent || "").toLowerCase().includes(query);
      section.classList.toggle("filtered", !!query && !match(section));
      for (const field of Array.from(section.querySelectorAll(".field"))) {
        field.classList.toggle(
          "filtered",
          !!query && !title.toLowerCase().includes(query) && !match(field),
        );
      }
    }
  }, [query, group, s.searchEngine, filterRev]);

  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.key === "Escape" && query) {
        e.preventDefault();
        setSearch("");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        const input = document.querySelector<HTMLInputElement>("nav input[type=search]");
        input?.focus();
        input?.select();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [query]);

  const set: SetSetting = (k, v) => setS((prev) => ({ ...prev, [k]: v }));
  const reset = (name: keyof ReturnType<typeof api.readingDefaults>) =>
    setS((prev) => ({ ...prev, ...clone(api.readingDefaults()[name]) }));
  const setAction = (i: number, patch: Partial<QuickAction>) =>
    set(
      "quickActions",
      s.quickActions.map((a, j) => (i === j ? { ...a, ...patch } : a)),
    );

  // 模型列表跟随未保存改动实时刷新（启用来源、缓存目录、自定义 ID）
  const models: ModelInfo[] = useMemo(
    () => clone(api.listModels(s)),
    [
      s.baseUrl,
      s.extraModels,
      s.cliClaudeEnabled,
      s.cliCodexEnabled,
      s.cliAgyEnabled,
      s.cliClaudeModels,
      s.cliCodexModels,
      s.cliAgyModels,
      s.cliAgyCatalog,
      s.deepseekCatalog,
    ],
  );

  const latestRef = useRef<Settings>(s);
  latestRef.current = s;
  const lastSavedRef = useRef<string>(JSON.stringify(s));
  const savingRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showStatus = (st: Status, autoClearMs = 0) => {
    if (clearStatusTimerRef.current) {
      clearTimeout(clearStatusTimerRef.current);
      clearStatusTimerRef.current = null;
    }
    setStatus(st);
    if (autoClearMs > 0) {
      clearStatusTimerRef.current = setTimeout(() => {
        clearStatusTimerRef.current = null;
        setStatus(null);
      }, autoClearMs);
    }
  };

  /** 立即持久化上次保存后改动的设置项；无变更时跳过写入，失败时保留错误提示；silent 用于卸载路径避免触发状态更新与定时器。 */
  const persistNow = (next?: Settings, forceFeedback = false, silent = false): boolean => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const target = next ?? latestRef.current;
    const serialized = JSON.stringify(target);
    if (!forceFeedback && serialized === lastSavedRef.current) return true;
    // 写回整份快照会覆盖别处的新值，也会固化未改动的默认操作。
    const patch = clone(changedSettings(lastSavedRef.current, target));
    savingRef.current = true;
    try {
      api.saveSettings(patch);
      lastSavedRef.current = serialized;
      if (!silent) showStatus({ ok: true, text: "已保存" }, 2500);
      return true;
    } catch (e: unknown) {
      // 抛错前可能已写入部分设置，从基线移除这些项，使下次保存必定重写。
      const saved = Object.entries(JSON.parse(lastSavedRef.current)).filter(([k]) => !(k in patch));
      lastSavedRef.current = JSON.stringify(Object.fromEntries(saved));
      if (!silent) showStatus({ ok: false, text: `保存失败：${errText(e)}` });
      return false;
    } finally {
      savingRef.current = false;
    }
  };

  const say = (key: string, st: Status) => setPanelMsg((p) => ({ ...p, [key]: st }));
  const persist = () => {
    persistNow(latestRef.current);
  };

  // 设置变更后自动防抖保存（初始化时 lastSavedRef 与 s 相同，不会误触发保存）
  useEffect(() => {
    const serialized = JSON.stringify(s);
    if (serialized === lastSavedRef.current) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    showStatus({ ok: true, text: "正在保存…" });
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      persistNow(latestRef.current);
    }, 300);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [s]);

  // 首选项面板与独立窗口可同时打开，阅读器也会改写设置：别处变更后刷新本页，保留尚未落盘的编辑。
  useEffect(() => {
    const sync = () => {
      // 忽略本页保存触发的事件，避免规范化后的值覆盖正在输入的内容。
      if (savingRef.current) return;
      const baseline = lastSavedRef.current;
      const fresh = clone(api.getSettings("draft"));
      lastSavedRef.current = JSON.stringify(fresh);
      setS((prev) => ({ ...fresh, ...changedSettings(baseline, prev) }));
    };
    const off = subscribe(api.events, (e) => {
      if (e.type === "settings-changed") sync();
    });
    window.addEventListener("focus", sync);
    return () => {
      off();
      window.removeEventListener("focus", sync);
    };
  }, []);

  // 页面关闭/切换时立即冲刷未落盘变更，避免刚切换开关就关窗口导致丢失
  useEffect(() => {
    const flush = (silent = false) => {
      if (JSON.stringify(latestRef.current) !== lastSavedRef.current) {
        persistNow(latestRef.current, false, silent);
      }
    };
    const onHide = () => flush(false);
    window.addEventListener("pagehide", onHide);
    window.addEventListener("beforeunload", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("beforeunload", onHide);
      flush(true);
      if (clearStatusTimerRef.current) {
        clearTimeout(clearStatusTimerRef.current);
        clearStatusTimerRef.current = null;
      }
    };
  }, []);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e: unknown) {
      say(key.split(":")[0] || key, { ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  const editMcp = (patch: Partial<WebMcpConfig>) => {
    setMcp({ ...mcp, ...patch });
    setDirty(true);
  };

  const save = () => {
    if (dirty) {
      try {
        api.applyWebMcpDraft(mcp);
        setMcp(clone(api.getWebMcpDraft()));
        setDirty(false);
      } catch (error) {
        showStatus({
          ok: false,
          text: error instanceof Error ? error.message : "请检查联网增强地址和认证信息",
        });
        return;
      }
    }
    persistNow(latestRef.current, true);
  };

  return (
    <div class="page">
      <header>
        <img class="logo" src="icons/icon.svg" alt="" />
        <div>
          <h1>Gloss 设置</h1>
          <div class="sub">笺注 · 与 AI 协同精读论文 · v{api.version}</div>
        </div>
      </header>

      <nav class="settings-nav" aria-label="设置分组">
        <div class="settings-tabs">
          {SETTINGS_GROUPS.map((g) => (
            <button
              key={g.id}
              type="button"
              class={!query && g.id === group ? "primary" : ""}
              aria-pressed={!query && g.id === group}
              onClick={() => {
                setSearch("");
                setGroup(g.id);
              }}
            >
              {g.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label="搜索设置"
          placeholder="搜索设置"
          value={search}
          onInput={(e) => setSearch(e.currentTarget.value)}
        />
      </nav>

      <ModelsSection
        api={api}
        query={query}
        group={group}
        settings={s}
        set={set}
        updateSettings={setS}
        models={models}
        persist={persist}
        busy={busy}
        run={run}
        say={say}
        panelMsg={panelMsg}
        onTabChange={() => {
          if (query) setFilterRev((n) => n + 1);
        }}
      />
      <ChatSection query={query} group={group} settings={s} set={set} />
      <OutlineSection query={query} group={group} settings={s} set={set} reset={reset} />
      <AnnotationSection
        query={query}
        group={group}
        settings={s}
        palette={palette}
        set={set}
        reset={reset}
      />
      <SelectionSection
        query={query}
        group={group}
        actions={s.quickActions}
        set={set}
        setAction={setAction}
        reset={reset}
      />
      <MinerSection api={api} query={query} group={group} settings={s} set={set} />
      <WebMcpSection query={query} group={group} mcp={mcp} dirty={dirty} editMcp={editMcp} />
      <WebSearchSection query={query} group={group} settings={s} set={set} />
      <ToolAccessSection
        query={query}
        group={group}
        settings={s}
        set={(key, value) => {
          // 权限变更立即生效，保存失败时不更新勾选状态。
          if (persistNow({ ...s, [key]: value })) set(key, value);
        }}
      />
      <LocalToolsSection query={query} group={group} settings={s} set={set} />
      <WorkspaceSection
        api={api}
        query={query}
        group={group}
        settings={s}
        set={set}
        persist={persist}
        busy={busy}
        run={run}
        say={say}
        panelMsg={panelMsg}
      />

      <footer>
        {status && <span class={status.ok ? "ok" : "err"}>{status.text}</span>}
        <button type="button" class="primary" onClick={save}>
          保存
        </button>
      </footer>
    </div>
  );
}

const root = document.getElementById("app");
if (root) {
  render(<App />, root);
}
