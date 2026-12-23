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
    assert.equal(defaults.skipBuild, false);

    const parsed = parseSmokeArgs(["--keep", "--skip-build", "--port", "24119", "--timeout", "12000", "--out", "tmp/smoke"], {});
    assert.deepEqual(parsed, {
      zoteroBin: "",
      keep: true,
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
    assert.equal(evaluateImageStats({ width: 100, height: 100, uniqueColors: 10, brightnessSpread: 40 }).ok, false);
    assert.equal(evaluateImageStats({ width: 1200, height: 800, uniqueColors: 1, brightnessSpread: 0 }).ok, false);
    assert.equal(evaluateImageStats({ width: 1200, height: 800, uniqueColors: 20, brightnessSpread: 3 }).ok, false);
    assert.equal(evaluateImageStats({ width: 1200, height: 800, uniqueColors: 128, brightnessSpread: 180 }).ok, true);
  });

  it("escapes HTML and renders smoke report gallery", () => {
    assert.equal(escapeHtml(`<script>"a"&'b'</script>`), "&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39;&lt;/script&gt;");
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
      ],
    });
    assert.ok(html.includes("01-startup.png"));
    assert.ok(html.includes("&lt;boom&gt;"));
    assert.ok(html.includes("FAILED"));
  });

  it("picks free X11 display and selects matching Linux window", () => {
    assert.equal(pickXDisplay([0, 99, 100]), ":101");
    assert.equal(pickXDisplay([]), ":99");
    assert.deepEqual(parseXdotoolGeometry("WINDOW=123\nX=0\nY=0\nWIDTH=1024\nHEIGHT=768\n"), { width: 1024, height: 768 });

    const wins = [
      { id: "1", width: 80, height: 40, title: "tiny" },
      { id: "2", width: 1200, height: 800, title: "我的文库 - Zotero" },
      { id: "3", width: 780, height: 860, title: "Gloss 设置" },
    ];
    assert.equal(selectLinuxWindow(wins, "Gloss 设置")?.id, "3");
    assert.equal(selectLinuxWindow(wins, "不存在的标题")?.id, "2");
    assert.equal(selectLinuxWindow([{ id: "1", width: 40, height: 40, title: "tiny" }], ""), null);
  });
});
