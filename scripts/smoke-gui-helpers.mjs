/**
 * Zotero GUI 冒烟测试的纯函数辅助模块（零外部依赖，便于 node --test 单测）：
 * - CLI 参数解析
 * - 极简 2 页样例 PDF 动态生成
 * - 确定性文章脉络测试数据构造
 * - 临时 Profile prefs.js 生成
 * - 截图统计非空白校验
 * - HTML 图览报告渲染
 */

/** 解析 `scripts/smoke-gui.mjs` 的命令行参数。 */
export function parseSmokeArgs(argv, env = process.env) {
  const opts = {
    zoteroBin: env.ZOTERO_BIN || "",
    keep: false,
    liveMode: "auto",
    skipBuild: false,
    port: 0,
    timeoutMs: 90_000,
    outDir: "build/smoke",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--benchmark") {
      opts.benchmark = true;
    } else if (arg === "--offline" || arg === "--live-llm") {
      if (opts.liveMode !== "auto") throw new Error("仅允许指定一次 --offline 或 --live-llm");
      opts.liveMode = arg === "--offline" ? "offline" : "required";
    } else if (arg === "--keep") {
      opts.keep = true;
    } else if (arg === "--skip-build") {
      opts.skipBuild = true;
    } else if (arg === "--zotero" && argv[i + 1]) {
      opts.zoteroBin = argv[++i];
    } else if (arg === "--port" && argv[i + 1]) {
      opts.port = Number(argv[++i]);
      if (!Number.isInteger(opts.port) || opts.port < 1024 || opts.port > 65535) {
        throw new Error(`无效端口：${argv[i]}`);
      }
    } else if (arg === "--timeout" && argv[i + 1]) {
      opts.timeoutMs = Number(argv[++i]);
      if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs < 1000) {
        throw new Error(`无效超时毫秒数：${argv[i]}`);
      }
    } else if (arg === "--out" && argv[i + 1]) {
      opts.outDir = argv[++i];
    } else {
      throw new Error(`未知或缺少参数值的选项：${arg}`);
    }
  }
  if (opts.benchmark) {
    if (opts.keep || opts.liveMode === "offline" || env.CI)
      throw new Error("--benchmark 不兼容 --keep、--offline 或 CI");
    opts.liveMode = "required";
  }
  return opts;
}

/** 从已占用的 X11 display 编号中选择一个空闲编号（默认从 :99 起，避免冲突）。 */
export function pickXDisplay(existingNums = [], start = 99) {
  const used = new Set(existingNums.filter((n) => Number.isInteger(n) && n >= 0));
  let candidate = start;
  while (used.has(candidate)) candidate++;
  return `:${candidate}`;
}

/** 根据标题关键字与窗口尺寸选择目标窗口（匹配失败则回退到最大窗口）。 */
export function selectLinuxWindow(windows, titleContains = "") {
  const valid = (windows || []).filter((w) => w?.id && w.width >= 120 && w.height >= 80);
  if (valid.length === 0) return null;
  const byArea = (a, b) => b.width * b.height - a.width * a.height;
  if (titleContains) {
    const needle = String(titleContains).toLowerCase();
    const matched = valid
      .filter((w) =>
        String(w.title || "")
          .toLowerCase()
          .includes(needle),
      )
      .sort(byArea);
    if (matched.length > 0) return matched[0];
  }
  return [...valid].sort(byArea)[0];
}

/** 解析 `xdotool getwindowgeometry --shell` 的输出。 */
export function parseXdotoolGeometry(output) {
  const text = String(output || "");
  const w = text.match(/^WIDTH=(\d+)$/m);
  const h = text.match(/^HEIGHT=(\d+)$/m);
  return {
    width: w ? Number(w[1]) : 0,
    height: h ? Number(h[1]) : 0,
  };
}

/** 将 PDF 文本流中的特殊字符转义。 */
function escapePdfText(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** 构造单页 PDF 文本内容流。 */
function buildPdfTextStream(lines) {
  const commands = ["BT"];
  for (const line of lines) {
    commands.push(`/F1 ${line.size} Tf`);
    commands.push(`1 0 0 1 ${line.x} ${line.y} Tm`);
    commands.push(`(${escapePdfText(line.text)}) Tj`);
  }
  commands.push("ET");
  return commands.join("\n");
}

/**
 * 动态生成极简但结构合法的 2 页 PDF（带准确 xref 字节偏移），
 * 用于冒烟测试导入 Zotero 阅读器，避免往仓库提交二进制 fixture。
 */
export function generateSamplePdf() {
  const page1Stream = buildPdfTextStream([
    { x: 64, y: 740, size: 18, text: "Gloss Smoke Test Paper" },
    { x: 64, y: 708, size: 12, text: "Abstract" },
    {
      x: 64,
      y: 688,
      size: 11,
      text: "This minimal two-page PDF validates Zotero reader rendering and Gloss UI hooks.",
    },
    {
      x: 64,
      y: 670,
      size: 11,
      text: "We measure attention-guided outline anchoring with deterministic synthetic text.",
    },
    { x: 64, y: 632, size: 13, text: "1. Introduction" },
    {
      x: 64,
      y: 612,
      size: 11,
      text: "Reading long scientific papers benefits from structured section navigation.",
    },
    {
      x: 64,
      y: 594,
      size: 11,
      text: "Equation (1): L(theta) = sum_i ||f(x_i; theta) - y_i||^2",
    },
  ]);

  const page2Stream = buildPdfTextStream([
    { x: 64, y: 740, size: 13, text: "2. Method and Evaluation" },
    {
      x: 64,
      y: 718,
      size: 11,
      text: "Our smoke test verifies toolbar injection, chat iframe mounting, and outline nodes.",
    },
    { x: 64, y: 680, size: 13, text: "3. Conclusion" },
    {
      x: 64,
      y: 660,
      size: 11,
      text: "All core UI surfaces render cleanly inside an isolated Zotero profile.",
    },
  ]);

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `6 0 obj\n<< /Length ${Buffer.byteLength(page1Stream, "utf8")} >>\nstream\n${page1Stream}\nendstream\nendobj\n`,
    `7 0 obj\n<< /Length ${Buffer.byteLength(page2Stream, "utf8")} >>\nstream\n${page2Stream}\nendstream\nendobj\n`,
  ];

  const header = "%PDF-1.4\n";
  const parts = [Buffer.from(header, "utf8")];
  const offsets = [0];
  let cursor = parts[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(obj, "utf8");
    parts.push(buf);
    cursor += buf.length;
  }

  const xrefOffset = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, "0000000000 65535 f \n"];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(Buffer.from(xrefLines.join("") + trailer, "utf8"));
  return Buffer.concat(parts);
}

/** 构造与 PaperOutline 结构对齐的确定性测试脉络数据（零 LLM 调用）。 */
export function buildSampleOutline(now = Date.now()) {
  return {
    version: 1,
    kind: "research",
    oneLine: "通过极简双页样例 PDF 验证 Zotero 阅读器与 Gloss 脉络面板渲染。",
    sections: [
      {
        key: "abstract",
        id: "s-abstract",
        sectionRef: "Sec 1",
        evidenceType: "作者原文",
        title: "摘要拆解",
        summary: "概述冒烟测试目标与确定性锚点校验方式。",
        anchors: [
          {
            page: 1,
            quote:
              "This minimal two-page PDF validates Zotero reader rendering and Gloss UI hooks.",
            comment: "摘要核心目标",
          },
        ],
        children: [
          {
            id: "s-abstract-goal",
            title: "PLM 时代的预训练语言模型与下游任务微调方法",
            period: "ChatGPT/LLM 之前",
            sectionRef: "III.A.1",
            evidenceType: "作者原文",
            summary: "用固定文本验证脉络节点锚定与阅读器联动。",
            anchors: [
              {
                page: 1,
                quote:
                  "We measure attention-guided outline anchoring with deterministic synthetic text.",
              },
            ],
            children: [],
          },
        ],
      },
      {
        key: "method",
        id: "s-method",
        title: "本文方法",
        summary: "校验工具栏注入、聊天 iframe 挂载与脉络树渲染。",
        anchors: [
          {
            page: 2,
            quote:
              "Our smoke test verifies toolbar injection, chat iframe mounting, and outline nodes.",
          },
        ],
        children: [],
      },
      {
        key: "conclusion",
        id: "s-conclusion",
        title: "结论",
        summary: "所有核心 UI 表面在隔离测试 Profile 下正常渲染。",
        anchors: [
          {
            page: 2,
            quote: "All core UI surfaces render cleanly inside an isolated Zotero profile.",
          },
        ],
        children: [],
      },
    ],
    relations: [
      {
        from: "s-abstract",
        to: "s-method",
        type: "addresses",
        label: "验证实现",
      },
    ],
    model: "smoke-fixture",
    created: now,
  };
}

/** 生成隔离临时 Zotero Profile 的 prefs.js 内容。 */
export function buildSeededPrefs({ port, dataDir }) {
  const entries = [
    ["extensions.autoDisableScopes", 0],
    ["extensions.enabledScopes", 15],
    ["xpinstall.signatures.required", false],
    ["extensions.zotero.httpServer.enabled", true],
    ["extensions.zotero.httpServer.port", Number(port)],
    ["extensions.zotero.httpServer.localAPI.enabled", false],
    ["extensions.zotero.firstRunGuidanceShown.pdfReader", true],
    ["extensions.zotero.firstRunGuidanceShown.sync", true],
    ["extensions.zotero.firstRun2", false],
    ["extensions.zotero.sync.autoSync", false],
    ["extensions.zotero.useDataDir", true],
    ["extensions.zotero.dataDir", dataDir],
    ["app.update.enabled", false],
    ["app.update.auto", false],
    ["browser.shell.checkDefaultBrowser", false],
    ["datareporting.policy.dataSubmissionEnabled", false],
    ["toolkit.telemetry.enabled", false],
  ];
  return (
    entries
      .map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`)
      .join("\n") + "\n"
  );
}

/** 采样中纯黑/近黑像素（R,G,B <= 4）的最大允许占比：避开 Zotero 暗色主题背景（#1c1c1c–#2b2b2b）。 */
const MAX_BLACK_PIXEL_RATIO = 0.25;
/** 采样网格中最大 4 连通纯黑/近黑块的最大允许占比：捕获内嵌 iframe 未合成绘出的黑块矩形。 */
const MAX_BLACK_BLOCK_RATIO = 0.12;

/** 根据截图采样统计判定是否为空白/损坏或包含异常黑块的截图。 */
export function evaluateImageStats(stats) {
  if (!stats || typeof stats.width !== "number" || typeof stats.height !== "number") {
    return { ok: false, reason: "缺少有效截图尺寸信息" };
  }
  if (stats.width < 200 || stats.height < 120) {
    return { ok: false, reason: `截图尺寸过小：${stats.width}x${stats.height}` };
  }
  if (typeof stats.uniqueColors !== "number" || stats.uniqueColors < 3) {
    return { ok: false, reason: `截图疑似纯色空白（采样颜色数=${stats.uniqueColors}）` };
  }
  if (typeof stats.brightnessSpread !== "number" || stats.brightnessSpread < 8) {
    return { ok: false, reason: `截图亮度变化过低（spread=${stats.brightnessSpread}）` };
  }
  if (
    typeof stats.largestBlackBlockRatio === "number" &&
    stats.largestBlackBlockRatio >= MAX_BLACK_BLOCK_RATIO
  ) {
    const pct = (stats.largestBlackBlockRatio * 100).toFixed(1);
    return { ok: false, reason: `截图疑似存在大面积纯黑矩形（最大连通黑块=${pct}%）` };
  }
  if (typeof stats.blackPixelRatio === "number" && stats.blackPixelRatio > MAX_BLACK_PIXEL_RATIO) {
    const pct = (stats.blackPixelRatio * 100).toFixed(1);
    return { ok: false, reason: `截图纯黑像素占比过高（${pct}%）` };
  }
  return { ok: true, reason: "" };
}

/** 转义 HTML 文本节点与属性值。 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 渲染简易离线图览报告 `build/smoke/index.html`。 */
export function renderSmokeReportHtml(report) {
  const cards = report.scenarios
    .map((s) => {
      const badge = s.skipped ? "SKIP" : s.passed ? "PASS" : "FAIL";
      const cls = s.skipped ? "skip" : s.passed ? "pass" : "fail";
      const img = s.screenshot
        ? `<a href="${escapeHtml(s.screenshot)}" target="_blank"><img src="${escapeHtml(s.screenshot)}" alt="${escapeHtml(s.id)}" /></a>`
        : `<div class="no-img">无截图</div>`;
      const details = s.error
        ? `<pre class="err">${escapeHtml(s.error)}</pre>`
        : `<p class="meta">${escapeHtml(s.detail || "")}</p>`;
      const size = s.imageStats
        ? `${s.imageStats.width}×${s.imageStats.height} · 采样色 ${s.imageStats.uniqueColors}`
        : "";
      return `
      <article class="card ${cls}">
        <header>
          <strong>${escapeHtml(s.id)} — ${escapeHtml(s.title)}</strong>
          <span class="badge ${cls}">${badge}</span>
        </header>
        <p class="meta">耗时 ${escapeHtml(s.durationMs)} ms ${size ? `· ${escapeHtml(size)}` : ""}</p>
        ${details}
        ${img}
      </article>`;
    })
    .join("\n");

  const summaryCls = report.passed ? "pass" : "fail";
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Gloss Zotero GUI Smoke Report</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 24px auto; max-width: 1120px; padding: 0 20px; line-height: 1.5; }
    .head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; border-bottom: 1px solid #8884; padding-bottom: 12px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 18px; margin-top: 20px; }
    .card { border: 1px solid #8884; border-radius: 10px; padding: 14px; }
    .card.fail { border-color: #d93025; }
    .card.skip { border-style: dashed; }
    .card header { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .badge { font-size: 12px; font-weight: 700; padding: 2px 8px; border-radius: 999px; }
    .badge.pass { background: #1e8e3e22; color: #188038; }
    .badge.fail { background: #d9302522; color: #c5221f; }
    .badge.skip { background: #80868b22; color: #5f6368; }
    @media (prefers-color-scheme: dark) {
      .badge.skip { color: #bdc1c6; }
    }
    .meta { margin: 6px 0; font-size: 12.5px; opacity: 0.8; }
    .err { white-space: pre-wrap; color: #c5221f; font-size: 12px; background: #d9302512; padding: 8px; border-radius: 6px; }
    img { width: 100%; height: auto; border: 1px solid #8883; border-radius: 6px; margin-top: 8px; display: block; }
    .no-img { padding: 40px; text-align: center; opacity: 0.6; border: 1px dashed #8884; border-radius: 6px; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="head">
    <div>
      <h1>Gloss Zotero GUI 冒烟报告</h1>
      <p class="meta">时间：${escapeHtml(report.timestamp)} · Zotero：${escapeHtml(report.zoteroBin)} · 端口：${escapeHtml(report.port)} · 总耗时：${escapeHtml(report.totalDurationMs)} ms</p>
    </div>
    <span class="badge ${summaryCls}">${report.passed ? (report.scenarios.some((s) => s.skipped) ? "PASSED WITH SKIPS" : "ALL PASSED") : "FAILED"}</span>
  </div>
  <main class="grid">
    ${cards}
  </main>
</body>
</html>
`;
}
