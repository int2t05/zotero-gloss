import { readingColors } from "../shared/reading-colors";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { clone, getApi } from "./api";
import { Collapsible, Dropdown } from "./ui";
import {
  Field,
  Toggle,
  modelOptions,
  parseJsonList,
  splitIds,
  type Status,
} from "./settings/controls";
import { LEVEL_LABELS, LEVEL_ORDER } from "./thinking-levels";
import { MinerSection } from "./settings/MinerSection";
import { ReadingSection, type ReadingSectionProps } from "./settings/ReadingSection";
import { SOURCES, sourceOf, type SourceDef, type SourceId } from "./settings/sources";
import { WorkspaceSection } from "./settings/WorkspaceSection";

const api = getApi();

function FixedThinkingDropdown() {
  return (
    <Dropdown
      value="fixed"
      onChange={() => undefined}
      options={[{ value: "fixed", label: "模型自带固定档位", disabled: true }]}
    />
  );
}

function App() {
  const [s, setS] = useState<any>(() => clone(api.getSettings()));
  const [tab, setTab] = useState<SourceId>(() => sourceOf(api.getSettings().model));
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [panelMsg, setPanelMsg] = useState<Record<string, Status>>({});
  const [remote, setRemote] = useState<string[]>(() =>
    parseJsonList<string>(api.getSettings().deepseekCatalog),
  );
  const [agyCatalog, setAgyCatalog] = useState<any[]>(() =>
    parseJsonList<any>(api.getSettings().cliAgyCatalog),
  );
  const [detected, setDetected] = useState<Record<string, any>>({});
  const [agy, setAgy] = useState<any>(null);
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
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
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
  }, [query, tab, s.readingStyle, s.searchEngine]);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.key === "Escape" && query) {
        e.preventDefault();
        setSearch("");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        const search = document.querySelector<HTMLInputElement>("nav input[type=search]");
        search?.focus();
        search?.select();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [query]);
  const [group, setGroup] = useState("阅读");
  const reset: ReadingSectionProps["reset"] = (name) =>
    setS((prev: any) => ({ ...prev, ...clone(api.readingDefaults()[name]) }));
  const set = (k: string, v: any) => setS((prev: any) => ({ ...prev, [k]: v }));

  // Model lists follow unsaved edits (enabled sources, discovered catalogs, extra model ids)
  const models: any[] = useMemo(
    () => clone(api.listModels(s)),
    [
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
  const defaultSource = sourceOf(s.model);
  const def = SOURCES.find((x) => x.id === tab) ?? SOURCES[0];

  const latestRef = useRef<any>(s);
  latestRef.current = s;
  const lastSavedRef = useRef<string>(JSON.stringify(s));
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

  /** 立即持久化当前设置快照；无变更时跳过写入，失败时保留错误提示；silent 用于卸载路径避免触发状态更新与定时器。 */
  const persistNow = (next?: any, forceFeedback = false, silent = false): boolean => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const target = next ?? latestRef.current;
    const serialized = JSON.stringify(target);
    if (!forceFeedback && serialized === lastSavedRef.current) return true;
    try {
      const patch = clone(target);
      // 过滤后为空代表仅显示固定按钮，写回原始 [] 会触发默认操作。
      if (patch.quickActions.length === 0) delete patch.quickActions;
      api.saveSettings(patch);
      lastSavedRef.current = serialized;
      if (!silent) showStatus({ ok: true, text: "已保存" }, 2500);
      return true;
    } catch (e: any) {
      if (!silent) showStatus({ ok: false, text: `保存失败：${e?.message || e}` });
      return false;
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
    } catch (e: any) {
      say(key.split(":")[0] || key, { ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(null);
    }
  };

  const refreshAgyCatalog = () =>
    run("agy:models", async () => {
      persist();
      const cat = clone(await api.cli.refreshAgyModels());
      const json = JSON.stringify(cat);
      setAgyCatalog(cat);
      set("cliAgyCatalog", json);
      say("agy", { ok: true, text: `已同步 ${cat.length} 个可用模型（所有模型菜单已更新）` });
    });

  const refreshDeepSeekModels = () =>
    run("deepseek:models", async () => {
      persist();
      const list = clone(await api.fetchRemoteModels());
      setRemote(list);
      set("deepseekCatalog", JSON.stringify(list));
      say("deepseek", {
        ok: true,
        text: `获取到 ${list.length} 个账户模型，点击标签即可加入或移出菜单`,
      });
    });

  const detect = (src: SourceDef) =>
    run(`${src.id}:detect`, async () => {
      if (src.id === "deepseek") return;
      persist();
      const r = clone(await api.cli.detect(src.id));
      setDetected((d) => ({ ...d, [src.id]: r }));
      if (src.id === "agy" && r.ok) {
        setAgy(
          clone(
            await api.cli
              .agyStatus()
              .catch((e: any) => ({ installed: false, message: String(e?.message || e) })),
          ),
        );
        if (!agyCatalog.length) {
          const cat = clone(await api.cli.refreshAgyModels().catch(() => []));
          if (cat.length) {
            setAgyCatalog(cat);
            set("cliAgyCatalog", JSON.stringify(cat));
          }
        }
      }
    });

  // Detect the CLI of the opened tab once
  useEffect(() => {
    if (def.bin && !detected[def.id]) void detect(def);
  }, [tab]);

  // MCP 更改需显式提交，避免自动保存尚未输入完整的地址或认证值。
  const [mcp, setMcp] = useState(() => clone(api.getWebMcpDraft()));
  const [dirty, setDirty] = useState(false);
  const editMcp = (patch: Partial<typeof mcp>) => {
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

  /** Make a source the default for chat and quick tasks. */
  const makeDefault = (src: SourceDef) => {
    const patch: any = {};
    if (src.enabledKey) patch[src.enabledKey] = true;
    const list: any[] = clone(api.listModels({ ...s, ...patch })).filter(
      (m: any) => m.source === src.id,
    );
    if (!list.length) return;
    const quick =
      src.id === "claude-code" ? list.find((m) => /haiku/i.test(m.id)) || list[0] : list[0];
    setS((prev: any) => ({ ...prev, ...patch, model: list[0].id, quickModel: quick.id }));
    say(src.id, {
      ok: true,
      text: `已设为默认：对话用「${list[0].name}」，翻译 / 结论用「${quick.name}」（自动保存）`,
    });
  };

  const testSource = (src: SourceDef) =>
    run(`${src.id}:test`, async () => {
      persist();
      if (src.id === "deepseek") {
        const r = clone(await api.testConnection());
        say(src.id, { ok: r.ok, text: r.message });
        const list = r.remoteModels || [];
        setRemote(list);
        if (list.length) set("deepseekCatalog", JSON.stringify(list));
        return;
      }
      const id = models.find((m) => m.source === src.id)?.id || src.id;
      say(src.id, { ok: true, text: "测试中…（CLI 首次启动可能需要十几秒）" });
      const r = clone(await api.testModel(id));
      say(src.id, { ok: r.ok, text: r.message });
    });

  const toggleIdInField = (field: string, id: string) => {
    const list = splitIds(s[field]);
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    set(field, next.join(", "));
  };

  const addAllToField = (field: string, ids: string[]) => {
    const cur = splitIds(s[field]);
    const merged = [...new Set([...cur, ...ids])];
    set(field, merged.join(", "));
  };

  const chatModel = models.find((m) => m.id === s.model);
  const chatFixedThinking = !!chatModel && chatModel.thinkingLevels?.length === 0;
  const levels: string[] = chatModel?.thinkingLevels?.length
    ? chatModel.thinkingLevels
    : ["off", "low", "high", "max"];
  const effectiveOutlineId = s.outlineModel || s.quickModel;
  const outlineModelObj = models.find((m) => m.id === effectiveOutlineId);
  const outlineFixedThinking = !!outlineModelObj && outlineModelObj.thinkingLevels?.length === 0;
  const cliPresets: any[] =
    def.bin && def.id !== "agy" && def.id !== "deepseek" ? clone(api.cli.presets(def.id)) : [];
  const activeCliExtra = def.modelsKey ? new Set(splitIds(s[def.modelsKey])) : new Set<string>();
  const activeDeepSeekExtra = new Set(splitIds(s.extraModels));
  const actions: any[] = s.quickActions;
  const setAction = (i: number, patch: any) =>
    set(
      "quickActions",
      actions.map((a, j) => (i === j ? { ...a, ...patch } : a)),
    );

  const sourceState = (src: SourceDef): { cls: string; text: string } => {
    if (src.id === "deepseek")
      return s.apiKey ? { cls: "on", text: "已配置 Key" } : { cls: "off", text: "未配置 Key" };
    const d = detected[src.id];
    if (!src.enabledKey || !s[src.enabledKey])
      return { cls: "off", text: d?.ok ? "已安装 · 未启用" : "未启用" };
    if (d && !d.ok) return { cls: "warn", text: "找不到 CLI" };
    return { cls: "on", text: "已启用" };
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

      <nav class="row" aria-label="设置分组" style={{ flexWrap: "wrap", marginBottom: 16 }}>
        {["阅读", "划词与批注", "模型", "网络搜索", "高级"].map((name) => (
          <button
            type="button"
            class={!query && name === group ? "primary" : ""}
            aria-pressed={!query && name === group}
            onClick={() => {
              setSearch("");
              setGroup(name);
            }}
          >
            {name}
          </button>
        ))}
        <input
          type="search"
          aria-label="搜索设置"
          placeholder="搜索设置"
          style={{ minWidth: 110, flex: 1 }}
          value={search}
          onInput={(e) => setSearch(e.currentTarget.value)}
        />
      </nav>
      <section hidden={!query && group !== "模型"}>
        <h2>模型来源</h2>
        <div class="hint top">
          可以用 DeepSeek API，也可以直接调用本机已登录的 Claude Code、Codex 或 Antigravity CLI。CLI
          通过 Zotero 本地服务（MCP）使用与内置 Agent 完全相同的论文 / 批注 /
          文献库工具。聊天框下方的模型菜单可以随时在已启用的来源之间切换。
        </div>
        <div class="sources" role="tablist">
          {SOURCES.map((src) => {
            const st = sourceState(src);
            return (
              <button
                type="button"
                role="tab"
                aria-selected={tab === src.id}
                class={`source${tab === src.id ? " active" : ""}`}
                onClick={() => setTab(src.id)}
              >
                <span class="source-head">
                  <span class={`dot ${st.cls}`} />
                  <span class="source-name">{src.label}</span>
                  {defaultSource === src.id && <span class="badge">默认</span>}
                </span>
                <span class="source-sub">{st.text}</span>
              </button>
            );
          })}
        </div>

        <div class="panel">
          {tab === "deepseek" ? (
            <>
              <Field
                label="API Key"
                hint="保存在 Zotero 本地偏好设置中。获取：platform.deepseek.com"
              >
                <div class="row">
                  <input
                    type={showKey ? "text" : "password"}
                    value={s.apiKey}
                    placeholder="sk-..."
                    onInput={(e) => set("apiKey", (e.target as HTMLInputElement).value.trim())}
                  />
                  <button type="button" onClick={() => setShowKey(!showKey)}>
                    {showKey ? "隐藏" : "显示"}
                  </button>
                </div>
              </Field>
              <Field label="API 地址" hint="默认 https://api.deepseek.com">
                <input
                  value={s.baseUrl}
                  onInput={(e) => set("baseUrl", (e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field
                label="额外模型 ID"
                hint="逗号分隔，或点「刷新模型列表」从接口拉取全部可用模型后直接点选"
              >
                <div class="row">
                  <input
                    value={s.extraModels}
                    placeholder="例如 deepseek-chat"
                    onInput={(e) => set("extraModels", (e.target as HTMLInputElement).value)}
                  />
                  <button type="button" onClick={refreshDeepSeekModels} disabled={!!busy}>
                    {busy === "deepseek:models" ? "获取中…" : "刷新模型列表"}
                  </button>
                </div>
                {remote.length > 0 && (
                  <div class="model-chips">
                    {remote.map((id) => {
                      const isBuiltin = models.some(
                        (m) => m.source === "deepseek" && m.builtin && m.id === id,
                      );
                      const on = isBuiltin || activeDeepSeekExtra.has(id);
                      return (
                        <button
                          type="button"
                          class={`model-chip${on ? " on" : ""}`}
                          disabled={isBuiltin}
                          title={
                            isBuiltin
                              ? "内置模型（始终显示）"
                              : on
                                ? "点击从模型菜单移出"
                                : "点击加入模型菜单"
                          }
                          onClick={() => toggleIdInField("extraModels", id)}
                        >
                          {on ? "✓ " : "+ "}
                          {id}
                        </button>
                      );
                    })}
                  </div>
                )}
              </Field>
            </>
          ) : (
            <>
              {def.enabledKey && (
                <Field label="启用" hint="启用后它的模型出现在所有模型菜单中">
                  <Toggle
                    checked={!!s[def.enabledKey]}
                    onChange={(v) => def.enabledKey && set(def.enabledKey, v)}
                    label={`在模型菜单中显示 ${def.label}`}
                  />
                </Field>
              )}
              <Collapsible summary="CLI 路径与检测" open={!!query}>
                <Field
                  label="可执行文件"
                  hint={
                    detected[def.id] ? (
                      <span class={detected[def.id].ok ? "ok" : "err"}>
                        {detected[def.id].message}
                      </span>
                    ) : (
                      `留空则在 PATH 与登录 shell 的 PATH 中查找 ${def.bin}`
                    )
                  }
                >
                  <div class="row">
                    <input
                      value={def.pathKey ? s[def.pathKey] : ""}
                      placeholder={`自动查找 ${def.bin}`}
                      onInput={(e) =>
                        def.pathKey && set(def.pathKey, (e.target as HTMLInputElement).value.trim())
                      }
                    />
                    <button
                      type="button"
                      onClick={() => detect(def)}
                      disabled={busy === `${def.id}:detect`}
                    >
                      {busy === `${def.id}:detect` ? "检测中…" : "检测"}
                    </button>
                  </div>
                </Field>
              </Collapsible>
              {def.id === "agy" ? (
                <Field
                  label="可用模型列表"
                  hint="自动从 agy models 同步你账号下的全部可用模型及各自的思考档位，启用来源后在对话、设置与文章脉络菜单中均可直接任意选择。点击下方模型可快速设为默认对话与脉络模型。"
                >
                  <div class="row">
                    <button type="button" onClick={refreshAgyCatalog} disabled={!!busy}>
                      {busy === "agy:models"
                        ? "同步中…"
                        : agyCatalog.length
                          ? `刷新模型列表（共 ${agyCatalog.length} 个）`
                          : "获取可用模型列表"}
                    </button>
                    <input
                      value={s.cliAgyModels}
                      placeholder="补充其他自定义模型 ID（可选，逗号分隔）"
                      onInput={(e) => set("cliAgyModels", (e.target as HTMLInputElement).value)}
                    />
                  </div>
                  {agyCatalog.length > 0 && (
                    <div class="model-chips">
                      {agyCatalog.map((m) => {
                        const fullId = `agy:${m.id}`;
                        const active = s.model === fullId || s.outlineModel === fullId;
                        const effortNote = m.efforts?.length ? m.efforts.join("/") : "固定档位";
                        return (
                          <button
                            type="button"
                            class={`model-chip${active ? " on" : ""}`}
                            title={`ID: ${m.id} · 思考档位: ${effortNote}（点击设为默认对话与脉络模型）`}
                            onClick={() => {
                              setS((prev: any) => ({
                                ...prev,
                                cliAgyEnabled: true,
                                model: fullId,
                                outlineModel: fullId,
                              }));
                              say("agy", {
                                ok: true,
                                text: `已选择「${m.label}」作为默认对话与脉络模型（自动保存，也可随时在聊天框或脉络栏切换）`,
                              });
                            }}
                          >
                            <span>{m.label}</span>
                            <span class="chip-meta">{effortNote}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </Field>
              ) : (
                <Field
                  label="可选模型列表"
                  hint={`点选常用模型加入菜单，或在输入框补充自定义 ID（逗号分隔；${def.modelsHint}）`}
                >
                  {cliPresets.length > 0 && (
                    <div class="model-chips" style="margin-top:0;margin-bottom:6px">
                      {cliPresets.map((p) => {
                        const on = activeCliExtra.has(p.id);
                        return (
                          <button
                            type="button"
                            class={`model-chip${on ? " on" : ""}`}
                            title={`${p.id}（点击${on ? "移出" : "加入"}模型菜单）`}
                            onClick={() => def.modelsKey && toggleIdInField(def.modelsKey, p.id)}
                          >
                            {on ? "✓ " : "+ "}
                            <span>{p.label}</span>
                            <span class="chip-meta">{p.id}</span>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        class="model-chip"
                        onClick={() =>
                          def.modelsKey &&
                          addAllToField(
                            def.modelsKey,
                            cliPresets.map((p) => p.id),
                          )
                        }
                      >
                        全选预设
                      </button>
                    </div>
                  )}
                  <input
                    value={def.modelsKey ? s[def.modelsKey] : ""}
                    onInput={(e) =>
                      def.modelsKey && set(def.modelsKey, (e.target as HTMLInputElement).value)
                    }
                  />
                </Field>
              )}
              {def.id === "agy" && (
                <>
                  <Field
                    label="Zotero 工具插件"
                    hint="Antigravity 只从全局配置读取 MCP 服务器，需要安装一个小插件（gloss）指向 Zotero 本地服务；只在 Zotero 发起 agy 对话时提供工具。"
                  >
                    <div class="row">
                      <span class={agy?.installed ? "ok" : "muted"}>
                        {agy ? agy.message : "未检测"}
                      </span>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() =>
                          run("agy:install", async () => {
                            persist();
                            const msg = await api.cli.installAgy();
                            setAgy(clone(await api.cli.agyStatus()));
                            say("agy", { ok: true, text: `插件已安装：${msg}` });
                          })
                        }
                      >
                        {busy === "agy:install"
                          ? "安装中…"
                          : agy?.installed
                            ? "重新安装"
                            : "安装插件"}
                      </button>
                      {agy?.installed && (
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() =>
                            run("agy:uninstall", async () => {
                              await api.cli.uninstallAgy();
                              setAgy(clone(await api.cli.agyStatus()));
                              say("agy", { ok: true, text: "插件已卸载" });
                            })
                          }
                        >
                          卸载
                        </button>
                      )}
                    </div>
                  </Field>
                  <Field
                    label="执行模式"
                    hint="「auto」让 agy 不经确认即可调用工具（在独立工作区中运行）；选「CLI 默认」则需要 agy 自己允许工具调用"
                  >
                    <Dropdown
                      value={s.cliAgyMode}
                      onChange={(v) => set("cliAgyMode", v)}
                      options={[
                        { value: "auto", label: "auto（推荐）" },
                        { value: "", label: "CLI 默认" },
                      ]}
                    />
                  </Field>
                </>
              )}
              <Field
                label="隔离 CLI 配置"
                hint="不加载 Claude Code / Codex 自己的用户设置、hooks 与 MCP 服务器（推荐）；若你依赖其中的代理或自定义模型提供方，可关闭"
              >
                <Toggle
                  checked={!!s.cliIsolateConfig}
                  onChange={(v) => set("cliIsolateConfig", v)}
                  label="使用干净的 CLI 环境"
                />
              </Field>
            </>
          )}
          <div class="row actions">
            {defaultSource !== tab && (
              <button type="button" class="primary" onClick={() => makeDefault(def)}>
                设为默认来源
              </button>
            )}
            <button type="button" onClick={() => testSource(def)} disabled={busy === `${tab}:test`}>
              {busy === `${tab}:test` ? "测试中…" : tab === "deepseek" ? "测试连接" : "测试对话"}
            </button>
            {(() => {
              const msg = panelMsg[tab];
              return msg ? <span class={msg.ok ? "ok" : "err"}>{msg.text}</span> : null;
            })()}
          </div>
        </div>
      </section>

      <section hidden={!query && group !== "模型"}>
        <h2>模型分配</h2>
        <Field
          label="默认对话模型"
          hint="新会话使用；每个会话可在输入框下方单独切换（包括切换来源）"
        >
          <Dropdown
            value={s.model}
            onChange={(v) => set("model", v)}
            options={modelOptions(models, [], s.model)}
          />
        </Field>
        <Field
          label="默认思考强度"
          hint={
            chatFixedThinking
              ? "当前默认对话模型为固定思考档位，运行时会自动省略 effort 参数"
              : "CLI 模型对应其 effort 参数；不支持的强度会改用最接近的一档"
          }
        >
          {chatFixedThinking ? (
            <FixedThinkingDropdown />
          ) : (
            <Dropdown
              value={s.thinkingLevel}
              onChange={(v) => set("thinkingLevel", v)}
              options={LEVEL_ORDER.filter((l) => levels.includes(l) || l === s.thinkingLevel).map(
                (l) => ({ value: l, label: LEVEL_LABELS[l] || l }),
              )}
            />
          )}
        </Field>
        <Field
          label="翻译 / 结论模型"
          hint="划词翻译、自动生成会话结论与图片描述（速度优先，DeepSeek 不开启思考）"
        >
          <Dropdown
            value={s.quickModel}
            onChange={(v) => set("quickModel", v)}
            options={modelOptions(models, [], s.quickModel)}
          />
        </Field>
        <Field
          label="脉络分析模型"
          hint="默认使用「翻译 / 结论模型」；也可以直接在 PDF 左侧「文章脉络」栏随时切换模型"
        >
          <Dropdown
            value={s.outlineModel}
            onChange={(v) => set("outlineModel", v)}
            options={modelOptions(
              models,
              [{ value: "", label: "与翻译 / 结论模型相同" }],
              s.outlineModel || undefined,
            )}
          />
        </Field>
        <Field
          label="脉络思考强度"
          hint={
            outlineFixedThinking
              ? "当前所选脉络模型为固定思考档位，运行时会自动省略 effort 参数"
              : "默认「中」；模型不支持的强度会自动改用较低一档"
          }
        >
          {outlineFixedThinking ? (
            <FixedThinkingDropdown />
          ) : (
            <Dropdown
              value={s.outlineThinking}
              onChange={(v) => set("outlineThinking", v)}
              options={[
                { value: "off", label: "关闭" },
                ...(outlineModelObj?.thinkingLevels?.length
                  ? outlineModelObj.thinkingLevels
                      .filter((l: string) => l !== "off")
                      .map((l: string) => ({
                        value: l,
                        label: l === "medium" ? "中（默认）" : LEVEL_LABELS[l] || l,
                      }))
                  : [
                      { value: "low", label: "低" },
                      { value: "medium", label: "中（默认）" },
                      { value: "high", label: "高" },
                    ]),
              ]}
            />
          )}
        </Field>
      </section>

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

      <section id="web-mcp" hidden={!query && group !== "网络搜索"}>
        <h2>联网增强 MCP{dirty && "（待保存）"}</h2>
        <Field
          label="启用联网增强"
          hint="启用后，搜索词和结果数量或网页 URL 和读取偏移量会发给指定服务。已配置但关闭或调用失败时使用免费搜索与本地抓取。移除后恢复下方设置。"
        >
          <Toggle
            checked={mcp.enabled}
            onChange={(enabled) => editMcp({ enabled })}
            label="点击底部「保存」生效"
          />
        </Field>
        <Field label="服务地址" hint="使用 HTTPS 或本机回环 HTTP。请勿在 URL 中填写密钥。">
          <input
            aria-label="MCP 服务地址"
            value={mcp.url}
            placeholder="https://example.org/mcp"
            onInput={(e) => editMcp({ url: e.currentTarget.value, headerValue: "" })}
          />
        </Field>
        <Field
          label="认证头（可选）"
          hint="可用 Authorization 或以 Key、Token、Auth 结尾的 X- 字段。"
        >
          <input
            aria-label="MCP 认证头"
            value={mcp.headerName}
            placeholder="Authorization"
            onInput={(e) => editMcp({ headerName: e.currentTarget.value, headerValue: "" })}
          />
        </Field>
        <Field
          label="认证值"
          hint="凭据在 Zotero 偏好中未加密保存。留空保留原值，更换地址或认证头后需重新输入或清除认证。"
        >
          <input
            aria-label="MCP 认证值"
            type="password"
            autoComplete="off"
            value={mcp.headerValue}
            placeholder="Bearer …"
            onInput={(e) => editMcp({ headerValue: e.currentTarget.value })}
          />
        </Field>
        <button type="button" onClick={() => editMcp({ headerName: "", headerValue: "" })}>
          清除认证
        </button>{" "}
        <button
          type="button"
          onClick={() => editMcp({ enabled: false, url: "", headerName: "", headerValue: "" })}
        >
          移除服务
        </button>
      </section>

      <MinerSection api={api} query={query} group={group} settings={s} set={set} />
      <ReadingSection
        query={query}
        group={group}
        settings={s}
        palette={palette}
        actions={actions}
        set={set}
        setAction={setAction}
        reset={reset}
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
