/**
 * 设置页「模型来源 / 模型分配」区块。
 */
import { useEffect, useState } from "preact/hooks";
import type { Settings } from "../../core/platform/config";
import type { AgyPluginStatus } from "../../core/runtime/agents/agy";
import type { DiscoveredCliModel } from "../../core/runtime/agents/providers";
import type { CliStatus } from "../../core/runtime/agents/runner";
import type { ModelInfo } from "../../core/runtime/llm";
import type { GlossApi } from "../../shared/protocol";
import { LEVEL_LABELS, LEVEL_ORDER, THINKING_MENU_LABELS } from "../../shared/thinking-levels";
import { clone } from "../api";
import { Collapsible, Dropdown } from "../ui";
import {
  Field,
  Toggle,
  errText,
  modelOptions,
  parseJsonList,
  splitIds,
  type SetSetting,
  type SettingsGroup,
  type Status,
} from "./controls";
import { SOURCES, sourceOf, type SourceDef, type SourceId } from "./sources";

type ModelListKey = "extraModels" | "cliClaudeModels" | "cliCodexModels" | "cliAgyModels";

function FixedThinkingDropdown() {
  return (
    <Dropdown
      value="fixed"
      onChange={() => undefined}
      options={[{ value: "fixed", label: "模型自带固定档位", disabled: true }]}
    />
  );
}

export interface ModelsSectionProps {
  api: GlossApi;
  query: string;
  group: SettingsGroup;
  settings: Settings;
  set: SetSetting;
  updateSettings: (updater: (prev: Settings) => Settings) => void;
  models: ModelInfo[];
  persist: () => void;
  busy: string | null;
  run: (key: string, fn: () => Promise<void>) => void;
  say: (key: string, msg: Status) => void;
  panelMsg: Record<string, Status>;
  onTabChange?: () => void;
}

export function ModelsSection({
  api,
  query,
  group,
  settings: s,
  set,
  updateSettings,
  models,
  persist,
  busy,
  run,
  say,
  panelMsg,
  onTabChange,
}: ModelsSectionProps) {
  const [tab, setTab] = useState<SourceId>(() => sourceOf(s.model));
  const [showKey, setShowKey] = useState(false);
  const [remote, setRemote] = useState<string[]>(() => parseJsonList<string>(s.deepseekCatalog));
  const [agyCatalog, setAgyCatalog] = useState<DiscoveredCliModel[]>(() =>
    parseJsonList<DiscoveredCliModel>(s.cliAgyCatalog),
  );
  const [detected, setDetected] = useState<Partial<Record<SourceId, CliStatus>>>({});
  const [agy, setAgy] = useState<AgyPluginStatus | null>(null);

  const defaultSource = sourceOf(s.model);
  const def = SOURCES.find((x) => x.id === tab) ?? SOURCES[0];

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
              .catch((e: unknown) => ({ installed: false, enabled: false, message: errText(e) })),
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

  // 切换来源标签时仅自动探测一次对应 CLI
  useEffect(() => {
    if (def.bin && !detected[def.id]) void detect(def);
  }, [tab]);

  useEffect(() => {
    onTabChange?.();
  }, [tab]);

  /** 将所选来源设为对话与快捷任务的默认来源。 */
  const makeDefault = (src: SourceDef) => {
    const patch: Partial<Settings> = {};
    if (src.enabledKey) patch[src.enabledKey] = true;
    const list = clone(api.listModels({ ...s, ...patch })).filter((m) => m.source === src.id);
    const first = list[0];
    if (!first) return;
    const quick = src.id === "claude-code" ? list.find((m) => /haiku/i.test(m.id)) || first : first;
    updateSettings((prev) => ({ ...prev, ...patch, model: first.id, quickModel: quick.id }));
    say(src.id, {
      ok: true,
      text: `已设为默认：对话用「${first.name}」，翻译 / 标题用「${quick.name}」（自动保存）`,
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

  const toggleIdInField = (field: ModelListKey, id: string) => {
    const list = splitIds(s[field]);
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    set(field, next.join(", "));
  };

  const addAllToField = (field: ModelListKey, ids: string[]) => {
    const cur = splitIds(s[field]);
    const merged = [...new Set([...cur, ...ids])];
    set(field, merged.join(", "));
  };

  const sourceState = (src: SourceDef): { cls: string; text: string } => {
    if (src.id === "deepseek")
      return s.apiKey ? { cls: "on", text: "已配置 Key" } : { cls: "off", text: "未配置 Key" };
    const d = detected[src.id];
    if (!src.enabledKey || !s[src.enabledKey])
      return { cls: "off", text: d?.ok ? "已安装 · 未启用" : "未启用" };
    if (d && !d.ok) return { cls: "warn", text: "找不到 CLI" };
    return { cls: "on", text: "已启用" };
  };

  const chatModel = models.find((m) => m.id === s.model);
  const chatFixedThinking = !!chatModel && chatModel.thinkingLevels?.length === 0;
  const levels: string[] = chatModel?.thinkingLevels?.length
    ? chatModel.thinkingLevels
    : ["off", "low", "high", "max"];
  const effectiveOutlineId = s.outlineModel || s.quickModel;
  const outlineModelObj = models.find((m) => m.id === effectiveOutlineId);
  const outlineFixedThinking = !!outlineModelObj && outlineModelObj.thinkingLevels?.length === 0;
  const cliPresets: DiscoveredCliModel[] =
    def.bin && def.id !== "agy" && def.id !== "deepseek" ? clone(api.cli.presets(def.id)) : [];
  const activeCliExtra = def.modelsKey ? new Set(splitIds(s[def.modelsKey])) : new Set<string>();
  const activeDeepSeekExtra = new Set(splitIds(s.extraModels));

  return (
    <>
      <section hidden={!query && group !== "models"}>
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
                      <span class={detected[def.id]?.ok ? "ok" : "err"}>
                        {detected[def.id]?.message}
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
                              updateSettings((prev) => ({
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

      <section hidden={!query && group !== "models"}>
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
          label="翻译 / 标题模型"
          hint="划词翻译、自动生成会话标题与图片描述（速度优先，DeepSeek 不开启思考）"
        >
          <Dropdown
            value={s.quickModel}
            onChange={(v) => set("quickModel", v)}
            options={modelOptions(models, [], s.quickModel)}
          />
        </Field>
        <Field
          label="脉络分析模型"
          hint="默认使用「翻译 / 标题模型」；也可以直接在 PDF 左侧「文章脉络」栏随时切换模型"
        >
          <Dropdown
            value={s.outlineModel}
            onChange={(v) => set("outlineModel", v)}
            options={modelOptions(
              models,
              [{ value: "", label: "与翻译 / 标题模型相同" }],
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
                "off",
                ...(outlineModelObj?.thinkingLevels?.length
                  ? outlineModelObj.thinkingLevels.filter((l: string) => l !== "off")
                  : ["low", "medium", "high"]),
              ].map((l: string) => ({
                value: l,
                label: THINKING_MENU_LABELS[l] || l,
              }))}
            />
          )}
        </Field>
      </section>
    </>
  );
}
