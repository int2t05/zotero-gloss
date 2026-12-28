import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSampleOutline,
  buildSeededPrefs,
  escapeHtml,
  evaluateImageStats,
  generateSamplePdf,
  parseSmokeArgs,
  parseXdotoolGeometry,
  pickXDisplay,
  renderSmokeReportHtml,
  selectLinuxWindow,
} from "../scripts/smoke-gui-helpers.mjs";

describe("smoke-gui helpers", () => {
  it("parses CLI options and validates port/timeout", () => {
    const defaults = parseSmokeArgs([], { ZOTERO_BIN: "D:\\Tools\\Zotero\\zotero.exe" });
    assert.equal(defaults.zoteroBin, "D:\\Tools\\Zotero\\zotero.exe");
    assert.equal(defaults.keep, false);
    assert.equal(parseSmokeArgs(["--offline"]).liveMode, "offline");
    assert.equal(parseSmokeArgs(["--live-llm"]).liveMode, "required");
    assert.throws(() => parseSmokeArgs(["--offline", "--live-llm"]));
    assert.equal(parseSmokeArgs(["--benchmark"], {}).liveMode, "required");
    assert.throws(() => parseSmokeArgs(["--benchmark", "--offline"]));
    assert.throws(() => parseSmokeArgs(["--keep", "--benchmark"]));
    assert.equal(defaults.skipBuild, false);

    const parsed = parseSmokeArgs(
      ["--keep", "--skip-build", "--port", "24119", "--timeout", "12000", "--out", "tmp/smoke"],
      {},
    );
    assert.deepEqual(parsed, {
      zoteroBin: "",
      keep: true,
      liveMode: "auto",
      skipBuild: true,
      port: 24119,
      timeoutMs: 12000,
      outDir: "tmp/smoke",
    });

    assert.throws(() => parseSmokeArgs(["--port", "80"], {}));
    assert.throws(() => parseSmokeArgs(["--unknown"], {}));
  });

  it("generates a valid 2-page PDF with exact xref byte offsets", () => {
    const pdf = generateSamplePdf();
    const text = pdf.toString("utf8");
    assert.ok(text.startsWith("%PDF-1.4\n"));
    assert.ok(text.includes("/Count 2"));
    assert.ok(text.includes("Gloss Smoke Test Paper"));
    assert.ok(text.trimEnd().endsWith("%%EOF"));

    const startXrefMatch = text.match(/startxref\n(\d+)\n%%EOF/);
    assert.ok(startXrefMatch);
    const xrefPos = Number(startXrefMatch[1]);
    assert.equal(pdf.subarray(xrefPos, xrefPos + 5).toString("utf8"), "xref\n");
  });

  it("builds a deterministic PaperOutline fixture", () => {
    const outline = buildSampleOutline(1700000000000);
    assert.equal(outline.version, 1);
    assert.equal(outline.created, 1700000000000);
    assert.equal(outline.sections.length, 3);
    assert.ok(outline.sections[0] !== undefined);
    assert.equal(outline.sections[0].key, "abstract");
    assert.equal(outline.relations.length, 1);
  });

  it("generates isolated profile prefs with unsigned addon loading enabled", () => {
    const prefs = buildSeededPrefs({ port: 24119, dataDir: "C:\\tmp\\data" });
    assert.ok(prefs.includes('user_pref("extensions.autoDisableScopes", 0);'));
    assert.ok(prefs.includes('user_pref("xpinstall.signatures.required", false);'));
    assert.ok(prefs.includes('user_pref("extensions.zotero.httpServer.port", 24119);'));
    assert.ok(prefs.includes('user_pref("extensions.zotero.dataDir", "C:\\\\tmp\\\\data");'));
  });

  it("flags blank or tiny screenshots and accepts normal ones", () => {
    assert.equal(
      evaluateImageStats({ width: 100, height: 100, uniqueColors: 10, brightnessSpread: 40 }).ok,
      false,
    );
    assert.equal(
      evaluateImageStats({ width: 1200, height: 800, uniqueColors: 1, brightnessSpread: 0 }).ok,
      false,
    );
    assert.equal(
      evaluateImageStats({ width: 1200, height: 800, uniqueColors: 20, brightnessSpread: 3 }).ok,
      false,
    );
    assert.equal(
      evaluateImageStats({ width: 1200, height: 800, uniqueColors: 128, brightnessSpread: 180 }).ok,
      true,
    );
  });

  it("escapes HTML and renders smoke report gallery", () => {
    assert.equal(
      escapeHtml(`<script>"a"&'b'</script>`),
      "&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39;&lt;/script&gt;",
    );
    const html = renderSmokeReportHtml({
      timestamp: "2026-12-23T00:00:00.000Z",
      zoteroBin: "D:\\Tools\\Zotero\\zotero.exe",
      port: 24119,
      passed: false,
      totalDurationMs: 1234,
      scenarios: [
        {
          id: "01-startup",
          title: "启动加载插件",
          passed: true,
          durationMs: 500,
          detail: "ok",
          screenshot: "01-startup.png",
          imageStats: { width: 1280, height: 800, uniqueColors: 80, brightnessSpread: 200 },
        },
        {
          id: "02-menu-prefs",
          title: "菜单与偏好设置",
          passed: false,
          durationMs: 734,
          error: "<boom>",
        },
        {
          id: "12-live-agent",
          title: "真实主 Agent",
          passed: false,
          skipped: true,
          durationMs: 0,
          detail: "--offline",
        },
      ],
    });
    assert.ok(html.includes("01-startup.png"));
    assert.ok(html.includes("&lt;boom&gt;"));
    assert.ok(html.includes("FAILED"));
    assert.ok(html.includes(">SKIP<"));
    assert.match(html, /\.badge\.skip\s*\{[^}]*background:/);
    assert.match(html, /\.badge\.skip\s*\{[^}]*color:/);
    assert.match(html, /\.card\.skip\s*\{[^}]*border-style:\s*dashed/);
  });

  it("picks free X11 display and selects matching Linux window", () => {
    assert.equal(pickXDisplay([0, 99, 100]), ":101");
    assert.equal(pickXDisplay([]), ":99");
    assert.deepEqual(parseXdotoolGeometry("WINDOW=123\nX=0\nY=0\nWIDTH=1024\nHEIGHT=768\n"), {
      width: 1024,
      height: 768,
    });

    const wins = [
      { id: "1", width: 80, height: 40, title: "tiny" },
      { id: "2", width: 1200, height: 800, title: "我的文库 - Zotero" },
      { id: "3", width: 780, height: 860, title: "Gloss 设置" },
    ];
    assert.equal(selectLinuxWindow(wins, "Gloss 设置")?.id, "3");
    assert.equal(selectLinuxWindow(wins, "不存在的标题")?.id, "2");
    assert.equal(selectLinuxWindow([{ id: "1", width: 40, height: 40, title: "tiny" }], ""), null);
  });

  it("handles malformed window dimensions and multi-candidate priority", () => {
    const candidates = [
      { id: "bad-zero", width: 0, height: 800, title: "Zotero" },
      { id: "bad-neg", width: -500, height: 600, title: "Zotero" },
      { id: "bad-nan", width: Number.NaN, height: 600, title: "Zotero" },
      { id: "bad-edge", width: 119, height: 80, title: "Zotero" },
      { id: "small-match", width: 400, height: 300, title: "gloss settings" },
      { id: "big-match", width: 900, height: 700, title: "GLOSS Settings" },
      { id: "min-ok", width: 120, height: 80, title: "fallback" },
    ];
    // 多个大小写不敏感匹配中优先选面积最大者
    assert.equal(selectLinuxWindow(candidates, "Gloss")?.id, "big-match");
    // 标题匹配但尺寸过小时忽略，回退到最大有效窗口
    assert.equal(selectLinuxWindow(candidates, "nonexistent")?.id, "big-match");
    assert.equal(
      selectLinuxWindow([{ id: "min-ok", width: 120, height: 80, title: "ok" }], "")?.id,
      "min-ok",
    );
    assert.equal(
      selectLinuxWindow([{ id: "tiny", width: 119, height: 80, title: "no" }], ""),
      null,
    );
    assert.equal(selectLinuxWindow([], "Zotero"), null);

    // 畸形/缺失的 xdotool 输出返回 0x0
    assert.deepEqual(parseXdotoolGeometry(""), { width: 0, height: 0 });
    assert.deepEqual(parseXdotoolGeometry("WIDTH=abc\nHEIGHT=\n"), { width: 0, height: 0 });
  });

  it("checks screenshot stat thresholds and escapes all HTML fields in report", () => {
    assert.equal(evaluateImageStats(null).ok, false);
    assert.equal(
      evaluateImageStats({ width: 199, height: 120, uniqueColors: 10, brightnessSpread: 20 }).ok,
      false,
    );
    assert.equal(
      evaluateImageStats({ width: 200, height: 120, uniqueColors: 2, brightnessSpread: 20 }).ok,
      false,
    );
    assert.equal(
      evaluateImageStats({ width: 200, height: 120, uniqueColors: 3, brightnessSpread: 7 }).ok,
      false,
    );
    assert.equal(
      evaluateImageStats({ width: 200, height: 120, uniqueColors: 3, brightnessSpread: 8 }).ok,
      true,
    );

    const html = renderSmokeReportHtml({
      timestamp: "2026-12-23T00:00:00.000Z",
      zoteroBin: `<"Zotero"&'bin'>`,
      port: 24119,
      passed: true,
      totalDurationMs: 42,
      scenarios: [
        {
          id: "01-<ok>",
          title: `Title "A" & 'B'`,
          passed: true,
          durationMs: 42,
          detail: `<img src=x onerror=alert(1)>`,
        },
      ],
    });
    assert.ok(html.includes("ALL PASSED"));
    assert.ok(html.includes("&lt;&quot;Zotero&quot;&amp;&#39;bin&#39;&gt;"));
    assert.ok(html.includes("01-&lt;ok&gt;"));
    assert.ok(html.includes("Title &quot;A&quot; &amp; &#39;B&#39;"));
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
    assert.ok(html.includes("无截图"));
  });

  it("rejects excessive pure-black pixels and large solid black blocks without flagging dark theme", () => {
    // 大面积纯黑矩形（例如 Xvfb 嵌套 iframe 未合成绘出的黑块）会拉高 brightnessSpread，但必须被拦截
    assert.equal(
      evaluateImageStats({
        width: 1280,
        height: 900,
        uniqueColors: 13,
        brightnessSpread: 255,
        blackPixelRatio: 0.16,
        largestBlackBlockRatio: 0.14,
      }).ok,
      false,
    );
    // 超过纯黑像素占比上限同样拦截
    assert.equal(
      evaluateImageStats({
        width: 1280,
        height: 900,
        uniqueColors: 30,
        brightnessSpread: 255,
        blackPixelRatio: 0.3,
        largestBlackBlockRatio: 0.08,
      }).ok,
      false,
    );
    // 阈值边界：低于阈值允许通过，达到块占比阈值拦截
    assert.equal(
      evaluateImageStats({
        width: 1280,
        height: 900,
        uniqueColors: 40,
        brightnessSpread: 220,
        blackPixelRatio: 0.25,
        largestBlackBlockRatio: 0.119,
      }).ok,
      true,
    );
    assert.equal(
      evaluateImageStats({
        width: 1280,
        height: 900,
        uniqueColors: 40,
        brightnessSpread: 220,
        blackPixelRatio: 0.12,
        largestBlackBlockRatio: 0.12,
      }).ok,
      false,
    );
    // 暗色主题（#1c1c1c–#2b2b2b 背景而非纯黑）与少量黑色文字/图标不应误报
    assert.equal(
      evaluateImageStats({
        width: 1280,
        height: 900,
        uniqueColors: 90,
        brightnessSpread: 180,
        blackPixelRatio: 0.02,
        largestBlackBlockRatio: 0.01,
      }).ok,
      true,
    );
  });
});
