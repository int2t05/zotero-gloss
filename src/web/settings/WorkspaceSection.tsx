/**
 * 设置页「CLI 工作区」管理区块。
 */
import { useState } from "preact/hooks";
import { localCommands } from "../../shared/local-commands";
import type { GlossApi } from "../../shared/protocol";
import { clone } from "../api";
import { Collapsible } from "../ui";
import { Field, fmtBytes, fmtTime, type Status, Toggle } from "./controls";

export interface WorkspaceSectionProps {
  api: GlossApi;
  query: string;
  group: string;
  settings: any;
  set: (key: string, value: any) => void;
  persist: () => void;
  busy: string | null;
  run: (key: string, fn: () => Promise<void>) => void;
  say: (key: string, msg: Status) => void;
  panelMsg: Record<string, Status>;
}

export function WorkspaceSection({
  api,
  query,
  group,
  settings: s,
  set,
  persist,
  busy,
  run,
  say,
  panelMsg,
}: WorkspaceSectionProps) {
  const [workspaces, setWorkspaces] = useState<any[] | null>(null);
  const [confirmDir, setConfirmDir] = useState<string | null>(null);
  const loadWorkspaces = () =>
    run("ws:list", async () => {
      persist();
      setConfirmDir(null);
      setWorkspaces(clone(await api.cli.listWorkspaces()));
    });
  return (
    <section hidden={!query && group !== "高级"}>
      <div id="local-tools">
        <h2>内置 pi · 本机文件工具</h2>
        <Field
          label="授权目录"
          hint="每行一个已有目录的绝对路径，不含末尾分隔符。请仅授权可信的专用目录，避开链接、Zotero 数据和密钥。修改前先关闭工具。"
        >
          <textarea
            aria-label="本机工具授权目录"
            rows={3}
            value={s.localToolRoots}
            disabled={s.localToolsEnabled === true}
            onInput={(e) => set("localToolRoots", e.currentTarget.value)}
          />
        </Field>
        <Field
          label="允许本机访问"
          hint={
            "默认关闭，仅 Linux 系统安装 /usr/bin/python3 时可用。开启且目录有效时，模型可直接读取目录内文本。路径、文件内容及命令输出会发送给模型。每次新建、覆盖或执行命令均需确认。bash 仅支持 " +
            localCommands.join("、") +
            "。"
          }
        >
          <Toggle
            checked={s.localToolsEnabled === true}
            onChange={(v) => set("localToolsEnabled", v)}
            label="启用 read、edit 和 bash"
          />
        </Field>
      </div>
      <h2>CLI 工作区</h2>
      <Collapsible summary="目录与清理选项" open={!!query}>
        <div class="hint top">
          每篇论文一个工作目录，作为 CLI 的工作区：保存 Agent
          说明（AGENTS.md）、论文信息与随消息发送的图片；CLI 自己的会话按目录续接。
        </div>
        <Field label="工作区根目录" hint={`留空使用 ${api.cli.defaultWorkspaceRoot()}`}>
          <div class="row">
            <input
              value={s.cliWorkspaceRoot}
              placeholder={api.cli.defaultWorkspaceRoot()}
              onInput={(e) => set("cliWorkspaceRoot", (e.target as HTMLInputElement).value.trim())}
            />
            <button
              type="button"
              onClick={() => {
                persist();
                void api.cli.reveal();
              }}
            >
              打开
            </button>
          </div>
        </Field>
        <div class="row actions">
          <button type="button" onClick={loadWorkspaces} disabled={busy === "ws:list"}>
            {workspaces ? "刷新列表" : "查看工作区"}
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() =>
              run("ws:clean", async () => {
                const n = await api.cli.cleanOrphans();
                say("ws", { ok: true, text: `已清理 ${n} 个已删除条目的工作区` });
                setWorkspaces(clone(await api.cli.listWorkspaces()));
              })
            }
          >
            清理孤立工作区
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() =>
              run("ws:prune", async () => {
                const n = await api.cli.pruneAttachments(30);
                say("ws", { ok: true, text: `已删除 ${n} 个 30 天前的图片附件` });
                setWorkspaces(clone(await api.cli.listWorkspaces()));
              })
            }
          >
            清理 30 天前的附件
          </button>
          {panelMsg["ws"] && (
            <span class={panelMsg["ws"].ok ? "ok" : "err"}>{panelMsg["ws"].text}</span>
          )}
        </div>
        {workspaces && (
          <div class="ws-list">
            {!workspaces.length && (
              <div class="muted">还没有工作区（使用 CLI 模型对话后自动创建）。</div>
            )}
            {workspaces.map((w) => (
              <div class={`ws${w.orphan ? " orphan" : ""}`}>
                <div class="ws-main">
                  <div class="ws-title">{w.title || w.name}</div>
                  <div class="ws-meta">
                    {w.orphan ? "条目已删除 · " : ""}
                    {w.files} 个文件 · {fmtBytes(w.bytes)} · {fmtTime(w.modified)}
                  </div>
                </div>
                <button type="button" onClick={() => void api.cli.reveal(w.dir)}>
                  打开
                </button>
                {confirmDir === w.dir ? (
                  <>
                    <span class="ws-meta">确认删除？（不影响会话记录）</span>
                    <button type="button" onClick={() => setConfirmDir(null)}>
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={busy === "ws:remove"}
                      onClick={() =>
                        run("ws:remove", async () => {
                          setConfirmDir(null);
                          await api.cli.removeWorkspace(w.dir);
                          setWorkspaces(clone(await api.cli.listWorkspaces()));
                        })
                      }
                    >
                      确认删除
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={() => setConfirmDir(w.dir)}>
                    删除
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </Collapsible>
    </section>
  );
}
