import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { colorRoles } from "../shared/reading-colors";
import { clone, getApi, subscribe } from "./api";
import { ActivityBar, AutoScroll, Composer, MessageList, Thumb, textOf } from "./components";
import { Markdown } from "./markdown";
import { useLinkHandler, useSession } from "./session-hooks";
import { Button, Chip, Dropdown, Notice, Toast, useNotice } from "./ui";

const api = getApi();

export function QuickApp() {
  const [job, setJob] = useState<any>(() => clone(api.quick.job));
  useEffect(() => subscribe(api.quick.changes, (j: any) => setJob(clone(j))), []);
  const { snap, runtime } = useSession(job?.sessionId || null);
  const jobRef = useRef(job);
  jobRef.current = job;
  const appRef = useRef<HTMLDivElement>(null);
  const onLink = useLinkHandler(() => jobRef.current?.paper);
  useEffect(() => {
    const el = appRef.current;
    if (!el) return;
    el.addEventListener("click", onLink);
    return () => el.removeEventListener("click", onLink);
  }, [onLink, job]);
  const [saved, setSaved] = useState<string | null>(null);
  const [role, setRole] = useState("");
  const [labels, setLabels] = useState("");
  const [saving, setSaving] = useState(false);
  const [includeTranslation, setIncludeTranslation] = useState(true);
  const [followUp, setFollowUp] = useState(false);
  const [copyOptions, setCopyOptions] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>();
  const notice = useNotice(5000);
  useEffect(() => {
    setSaved(null);
    setRole("");
    setLabels("");
    setSaving(false);
    setFollowUp(false);
    setCopyOptions(false);
    setCopied(false);
    clearTimeout(copyTimer.current);
    setIncludeTranslation(true);
    notice.clear();
  }, [job?.id]);
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const slice = useMemo(() => {
    if (!snap || job?.startIndex == null) return [];
    return snap.messages.slice(job.startIndex);
  }, [snap?.version, job?.startIndex, job?.sessionId]);

  if (!job)
    return (
      <div class="app quick">
        <div class="empty small muted">选中文本后选择操作</div>
      </div>
    );

  const lastAssistant = [...slice]
    .reverse()
    .find((m) => m.role === "assistant" && textOf(m).trim());
  const copy = async (text: string) => {
    try {
      if (!api.quick.copyText(job.id, text)) return;
      if (jobRef.current?.id === job.id) {
        setCopyOptions(false);
        setCopied(true);
        clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopied(false), 1600);
      }
    } catch {
      notice.error("无法访问剪贴板，请手动选择文本复制。");
    }
  };
  const copyImage = async () => {
    try {
      const image = new Image();
      image.src = job.image.dataUrl;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(image, 0, 0);
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
      if (!png || jobRef.current?.id !== job.id) return;
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    } catch {
      notice.error("复制图片失败，可使用保存图片。");
    }
  };
  const resultText = job.kind === "translate" ? job.output : textOf(lastAssistant);
  const imageActions: any[] = job.kind === "image" ? clone(api.imageActions()) : [];
  const busy = job.kind === "translate" ? job.status === "running" : !!snap?.isStreaming;
  const canSaveImageAnn =
    job.kind !== "image" ||
    !!job.annotationKey ||
    !!job.image?.selection ||
    (Array.isArray(job.image?.rect) &&
      job.image.rect.length === 4 &&
      Array.isArray(job.image?.pageView) &&
      job.image.pageView.length === 4);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const key = await api.quick.saveAsAnnotation(
        job.kind === "translate" && !includeTranslation ? "" : resultText,
        job.id,
        role,
        labels,
      );
      if (jobRef.current?.id === job.id) setSaved(key);
    } catch (e: any) {
      notice.error(String(e?.message || e));
    } finally {
      if (jobRef.current?.id === job.id) setSaving(false);
    }
  };

  return (
    <div class="app quick" ref={appRef}>
      <AutoScroll dep={`${job.output.length}:${snap?.version}:${textOf(snap?.streaming).length}`}>
        {job.kind === "image" && job.image ? (
          <div class="image-src">
            <Thumb img={job.image} />
            <div class="muted small">
              第 {job.image.pageLabel} 页
              {job.annotationKey
                ? " · 图片批注"
                : job.image.isSdtCapture
                  ? " · 阅读模式截图"
                  : " · 框选区域"}
            </div>
          </div>
        ) : (
          <div class="quote-src" title={job.selection.text}>
            “
            {job.selection.text.length > 220
              ? job.selection.text.slice(0, 220) + "…"
              : job.selection.text}
            ”
          </div>
        )}
        {job.kind === "image" && job.status === "input" && (
          <div class="image-actions">
            {imageActions.map((a) => (
              <Chip onClick={() => void api.quick.runImage(a.prompt)}>{a.label}</Chip>
            ))}
          </div>
        )}
        {job.kind === "translate" ? (
          <div class="messages">
            <div class="msg assistant">
              {job.output ? (
                <Markdown text={job.output} />
              ) : (
                job.status === "running" && (
                  <div class="thinking-live">
                    <span class="spinner" /> 翻译中…
                  </div>
                )
              )}
              {job.status === "error" && (
                <Notice tone="error">
                  <span class="gl-notice-body">翻译失败：{job.error}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => api.quick.retranslate(job.id, job.language || "")}
                  >
                    重试
                  </Button>
                </Notice>
              )}
            </div>
          </div>
        ) : job.status === "error" ? (
          <Notice tone="error">{job.error}</Notice>
        ) : snap ? (
          <MessageList
            messages={slice.filter((m: any, i: number) => !(i === 0 && m.role === "user"))}
            streaming={snap.streaming}
            pendingTools={snap.pendingTools}
            activeTools={snap.activeTools}
            isStreaming={snap.isStreaming}
            onRetry={() => runtime?.retry()}
          />
        ) : job.status === "input" ? null : (
          <div class="thinking-live">
            <span class="spinner" /> 准备中…
          </div>
        )}
      </AutoScroll>
      {job.kind === "image" && job.image && (
        <div class="quick-actions">
          <Chip onClick={copyImage}>复制图片</Chip>
          <Chip
            onClick={() =>
              api.quick.saveImage(job.id).catch((e: unknown) => notice.error(String(e)))
            }
          >
            保存图片
          </Chip>
          {!resultText && !busy && !job.annotationKey && canSaveImageAnn && (
            <Chip onClick={save} disabled={saving || !!saved}>
              {saved ? "已保存" : job.image.selection ? "高亮正文" : "保存图片批注"}
            </Chip>
          )}
          {job.image.selection && (
            <span class="small muted">
              将高亮「{job.image.selection.text.slice(0, 60)}
              {job.image.selection.text.length > 60 ? "…" : ""}」
            </span>
          )}
          {!canSaveImageAnn && (
            <span class="small muted">截图无法对应单个 PDF 区域，可在原 PDF 中框选批注。</span>
          )}
        </div>
      )}
      {resultText && !busy && job.status !== "error" && (
        <div class="quick-actions">
          <Chip onClick={() => copy(resultText)}>
            {copied ? "已复制" : job.kind === "translate" ? "复制译文" : "复制"}
          </Chip>
          {job.kind === "translate" && (
            <Chip
              aria-expanded={followUp}
              onClick={() => {
                setCopyOptions(false);
                setFollowUp(!followUp);
              }}
            >
              追问
            </Chip>
          )}
          {canSaveImageAnn && (
            <Chip onClick={save} disabled={saving || !!saved}>
              {saved
                ? "已保存"
                : job.image?.selection
                  ? "高亮正文"
                  : job.kind === "image"
                    ? job.annotationKey
                      ? "追加评论"
                      : "保存图片批注"
                    : "保存批注"}
            </Chip>
          )}
          {job.kind === "translate" && (
            <>
              <Chip
                aria-expanded={copyOptions}
                onClick={() => {
                  setFollowUp(false);
                  setCopyOptions(!copyOptions);
                }}
              >
                {copyOptions ? "收起" : "更多"}
              </Chip>
              {copyOptions && (
                <div class="translation-options">
                  <div>
                    <Dropdown
                      compact
                      ariaLabel="切换本次译文语言"
                      value={job.language || ""}
                      options={[
                        { value: "", label: "自动方向" },
                        ...["简体中文", "English", "日本語", "Deutsch", "Français"].map((lang) => ({
                          value: lang,
                          label: lang,
                        })),
                      ]}
                      onChange={(lang) => api.quick.retranslate(job.id, lang)}
                    />
                    <button
                      type="button"
                      class="link-btn"
                      onClick={() => api.quick.retranslate(job.id, job.language || "")}
                    >
                      重译
                    </button>
                    <button type="button" class="link-btn" onClick={() => copy(job.selection.text)}>
                      复制原文
                    </button>
                    <button
                      type="button"
                      class="link-btn"
                      onClick={() => copy(job.selection.text + "\n\n" + resultText)}
                    >
                      复制双语
                    </button>
                  </div>
                  {!saved && (
                    <div>
                      <Dropdown
                        compact
                        ariaLabel="批注颜色与标签"
                        value={role}
                        options={[
                          { value: "", label: "默认颜色" },
                          ...Object.entries(colorRoles).map(([key, name]) => ({
                            value: key,
                            label: name,
                          })),
                        ]}
                        onChange={setRole}
                      />
                      <input
                        aria-label="附加标签"
                        placeholder="标签，逗号分隔"
                        size={12}
                        value={labels}
                        onInput={(e) => setLabels(e.currentTarget.value)}
                      />
                      <label>
                        <input
                          type="checkbox"
                          checked={includeTranslation}
                          onChange={(e) => setIncludeTranslation(e.currentTarget.checked)}
                        />
                        附译文
                      </label>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
      <Toast notice={notice.notice} onClose={notice.clear} />
      {job.kind !== "translate" && <ActivityBar snap={snap} />}
      {(job.kind !== "translate" || followUp) && (
        <Composer
          busy={busy}
          onSend={async (t) => {
            await api.quick.submitAsk(t);
            return api.quick.job?.status !== "error";
          }}
          onStop={() => runtime?.abort()}
          autoFocus={followUp || job.kind === "ask" || job.kind === "image"}
          placeholder={
            (job.kind === "ask" || job.kind === "image") && !job.sessionId
              ? "输入问题，Enter 发送"
              : "继续追问…"
          }
        />
      )}
    </div>
  );
}
