/**
 * 设置页「内置 pi · 本机文件工具」区块。
 */
import type { Settings } from "../../core/platform/config";
import { localCommands } from "../../shared/local-commands";
import { Field, Toggle, type SetSetting, type SettingsGroup } from "./controls";

export interface LocalToolsSectionProps {
  query: string;
  group: SettingsGroup;
  settings: Settings;
  set: SetSetting;
}

export function LocalToolsSection({ query, group, settings: s, set }: LocalToolsSectionProps) {
  return (
    <section id="local-tools" hidden={!query && group !== "local"}>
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
    </section>
  );
}
