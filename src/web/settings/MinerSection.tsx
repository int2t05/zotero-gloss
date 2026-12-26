import { useEffect, useState } from "preact/hooks";
import type { GlossApi } from "../../shared/protocol";
import { Field, Toggle, fmtBytes, type SetSetting, type SettingsGroup } from "./controls";

interface Props {
  api: GlossApi;
  group: SettingsGroup;
  query: string;
  settings: ReturnType<GlossApi["getSettings"]>;
  set: SetSetting;
}

export function MinerSection({ api, group, query, settings: s, set }: Props) {
  const [usage, setUsage] = useState("统计中…");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const refresh = () =>
      void api.minerCacheBytes().then(
        (bytes) => setUsage(fmtBytes(bytes)),
        () => setUsage("统计失败"),
      );
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [api]);
  const clear = async () => {
    setBusy(true);
    try {
      await api.clearParsedPdfs();
      setUsage(fmtBytes(await api.minerCacheBytes()));
    } catch {
      setUsage("清理或统计失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section data-mineru="" hidden={!query && group !== "external"}>
      <h2>MinerU · PDF 解析增强</h2>
      <div class="hint top">
        启用并触发解析时会上传完整 PDF 至所配置的服务，可能消耗额度。默认使用内置提取。打开 PDF
        后，在「工具」菜单解析、重新解析或取消。取消无法撤回已上传的数据。
      </div>
      <Field label="启用 MinerU">
        <Toggle
          checked={s.minerEnabled}
          onChange={(v) => {
            set("minerEnabled", v);
            if (!v) set("minerAuto", false);
          }}
        />
      </Field>
      <Field
        label="Base URL"
        hint="留空使用官方 API。自部署填写支持 /file_parse 的服务根地址，限 HTTPS 或本机回环 HTTP。更改地址将清空密钥并关闭自动上传。"
      >
        <input
          placeholder="https://mineru.net/api/v4"
          value={s.minerBaseUrl}
          onInput={(e) => {
            set("minerBaseUrl", e.currentTarget.value.trim());
            set("minerKey", "");
            set("minerAuto", false);
          }}
        />
      </Field>
      <Field label="MinerU API Key" hint="使用官方服务时必填，密钥保存在本机偏好设置中。">
        <input
          type="password"
          autoComplete="off"
          value={s.minerKey}
          onInput={(e) => set("minerKey", e.currentTarget.value.trim())}
        />
      </Field>
      <Field label="自动上传" hint="启用后，首次选中无缓存的 PDF 阅读器标签时自动上传解析。">
        <Toggle
          checked={s.minerAuto}
          onChange={(v) => set("minerAuto", v)}
          label="打开无缓存论文时自动调用 MinerU"
        />
      </Field>
      <Field label="本地缓存" hint="清理会取消正在进行的解析，并删除所有论文的 MinerU 正文缓存。">
        <div class="row">
          <span aria-live="polite">{usage}</span>
          <button type="button" disabled={busy} onClick={clear}>
            清理解析缓存
          </button>
        </div>
      </Field>
    </section>
  );
}
