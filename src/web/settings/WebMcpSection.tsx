/**
 * 设置页「联网增强 MCP」区块。
 */
import type { WebMcpConfig } from "../../core/platform/config";
import { Field, Toggle, type SettingsGroup } from "./controls";

export interface WebMcpSectionProps {
  query: string;
  group: SettingsGroup;
  mcp: WebMcpConfig;
  dirty: boolean;
  editMcp: (patch: Partial<WebMcpConfig>) => void;
}

export function WebMcpSection({ query, group, mcp, dirty, editMcp }: WebMcpSectionProps) {
  return (
    <section id="web-mcp" hidden={!query && group !== "external"}>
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
  );
}
