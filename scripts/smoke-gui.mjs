/**
 * Zotero GUI 冒烟测试 CLI：
 * - 在隔离的临时 Zotero Profile 中自动安装 dev XPI（含 /gloss/eval）
 * - 逐场景断言 Zotero 主窗口、Gloss 菜单/偏好设置、PDF 阅读器工具栏、
 *   聊天侧栏 iframe、文章脉络面板与独立设置窗口
 * - 通过 Win32 CopyFromScreen（异常回退 PrintWindow）截取真实窗口像素并做非空白校验
 * - 输出产物到 build/smoke/（*.png、report.json、index.html）
 *
 * 用法：
 *   npm run smoke:gui
 *   node scripts/smoke-gui.mjs [--offline | --live-llm | --benchmark] [--zotero <path>] [--keep] [--skip-build] [--port <n>] [--timeout <ms>] [--out <dir>]
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DOCKED_TOOLBAR_SELECTORS } from "../src/core/selection/docked-toolbar.ts";
import { SETTINGS_GROUPS } from "../src/shared/settings-groups.ts";
import { CAPTURE_PS1, captureWindow, startXvfb } from "./smoke-gui-capture.mjs";
import {
  buildSampleOutline,
  buildSeededPrefs,
  generateSamplePdf,
  parseSmokeArgs,
  renderSmokeReportHtml,
} from "./smoke-gui-helpers.mjs";
import { archiveTrace, createLiveConfigResolver } from "./smoke-live.mjs";
import { runLiveAgent, runLiveOutline } from "./smoke-live-scenarios.mjs";

const groupLabels = Object.fromEntries(SETTINGS_GROUPS.map(({ id, label }) => [id, label]));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ID = "gloss@gloss.local";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 获取一个空闲的 127.0.0.1 端口。 */
async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** 探测本机 Zotero 可执行文件路径。 */
function resolveZoteroBin(explicitBin) {
  if (explicitBin) {
    if (!existsSync(explicitBin)) throw new Error(`指定的 Zotero 不存在：${explicitBin}`);
    return explicitBin;
  }
  if (process.platform === "win32") {
    try {
      const running = execFileSync(
        "pwsh",
        [
          "-NoProfile",
          "-Command",
          "(Get-Process zotero -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path)",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
      if (running && existsSync(running)) return running;
    } catch {
      // ignore
    }
    const candidates = [
      "C:\\Program Files\\Zotero\\zotero.exe",
      "C:\\Program Files (x86)\\Zotero\\zotero.exe",
      "D:\\Tools\\Zotero\\zotero.exe",
      "D:\\Program Files\\Zotero\\zotero.exe",
    ];
    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
  } else if (process.platform === "darwin") {
    const mac = "/Applications/Zotero.app/Contents/MacOS/zotero";
    if (existsSync(mac)) return mac;
  } else if (process.platform === "linux") {
    try {
      const fromPath = execFileSync("which", ["zotero"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (fromPath && existsSync(fromPath)) return fromPath;
    } catch {
      // ignore
    }
    for (const c of ["/opt/zotero/zotero", "/usr/local/bin/zotero", "/usr/bin/zotero"]) {
      if (existsSync(c)) return c;
    }
  }
  throw new Error("未自动探测到 Zotero 可执行文件，请通过 --zotero <path> 或 ZOTERO_BIN 指定");
}

/** 调用 dev 构建暴露的 POST /gloss/eval 端点。 */
async function sendEval(port, code, timeoutMs = 15_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/gloss/eval`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: code,
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from /gloss/eval:\n${text}`);
    }
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

/** 轮询等待条件满足。 */
async function waitFor(fn, { timeoutMs = 15_000, intervalMs = 300, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `等待超时（${label}）：${lastErr ? String(lastErr.message || lastErr) : "条件未成立"}`,
  );
}

/** 结束测试 Zotero 进程树。 */
function stopProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      try {
        execFileSync("pkill", ["-TERM", "-P", String(pid)], { stdio: "ignore" });
      } catch {
        // ignore
      }
      process.kill(pid, "SIGTERM");
    }
  } catch {
    // 进程可能已退出
  }
}

async function main() {
  const opts = parseSmokeArgs(process.argv.slice(2));
  // 配置只从专用文件读入内存，不让同名环境变量传入子进程。
  for (const key of ["API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL"]) delete process.env[key];
  const totalStart = Date.now();
  const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
  const outDir = path.resolve(ROOT, opts.outDir);
  // 每轮运行前清理旧产物，避免将上轮陈旧截图误当作本轮验收依据
  await rm(outDir, { recursive: true, force: true }).catch(() => {});
  await mkdir(outDir, { recursive: true });

  if (!opts.skipBuild) {
    console.log("[smoke] Running development build without local key ...");
    execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/build.mjs"), "--dev", "--no-local-key"],
      {
        cwd: ROOT,
        stdio: "inherit",
      },
    );
  }

  const xpiPath = path.join(ROOT, `build/zotero-gloss-${pkg.version}.xpi`);
  if (!existsSync(xpiPath)) {
    throw new Error(`未找到构建产物：${xpiPath}（请勿在首次运行时加 --skip-build）`);
  }

  const zoteroBin = resolveZoteroBin(opts.zoteroBin);
  const port = opts.port || (await getFreePort());
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "zotero-gloss-smoke-"));
  const profileDir = path.join(tmpRoot, "profile");
  const dataDir = path.join(tmpRoot, "data");
  // 每次求值都核对隔离目录，防止指定端口上已有其他 Zotero 实例。
  const zoteroEval = (port, code, timeoutMs) =>
    sendEval(
      port,
      "if (Zotero.DataDirectory.dir !== " +
        JSON.stringify(dataDir) +
        ') throw new Error("非冒烟数据目录");\n' +
        code,
      timeoutMs,
    );
  const extDir = path.join(profileDir, "extensions");
  const captureScript = path.join(tmpRoot, "capture.ps1");
  const samplePdfPath = path.join(tmpRoot, "gloss-smoke-sample.pdf");

  const scenarios = [];
  const runScenario = async (id, title, fn) => {
    const start = Date.now();
    process.stdout.write(`[smoke] ${id} ${title} ... `);
    try {
      const info = await fn();
      const durationMs = Date.now() - start;
      scenarios.push({
        id,
        title,
        passed: !info?.skipped,
        skipped: !!info?.skipped,
        durationMs,
        detail: info?.detail || "",
        screenshot: info?.screenshot,
        imageStats: info?.imageStats,
      });
      console.log(info?.skipped ? `SKIP (${info.detail})` : `PASS (${durationMs} ms)`);
    } catch (err) {
      const durationMs = Date.now() - start;
      const message = String(err?.message || err);
      scenarios.push({
        id,
        title,
        passed: false,
        durationMs,
        error: message,
      });
      console.log(`FAIL (${durationMs} ms)\n  ${message}`);
    }
  };

  let xvfb = null;
  let child = null;
  let spawnError = null;
  let createdItem = null;
  try {
    await mkdir(extDir, { recursive: true });
    await mkdir(dataDir, { recursive: true });
    await copyFile(xpiPath, path.join(extDir, `${PLUGIN_ID}.xpi`));
    await writeFile(path.join(profileDir, "prefs.js"), buildSeededPrefs({ port, dataDir }), "utf8");
    if (process.platform === "win32") {
      await writeFile(captureScript, CAPTURE_PS1, "utf8");
    }
    await writeFile(samplePdfPath, generateSamplePdf());

    let zoteroEnv = process.env;
    if (process.platform === "linux") {
      xvfb = await startXvfb(waitFor);
      zoteroEnv = {
        ...process.env,
        DISPLAY: xvfb.display,
        GDK_BACKEND: "x11",
        MOZ_ENABLE_WAYLAND: "0",
      };
      console.log(`[smoke] Xvfb: ${xvfb.display}`);
    }

    console.log(`[smoke] Zotero: ${zoteroBin}`);
    console.log(`[smoke] Profile: ${profileDir}`);
    console.log(`[smoke] Port: ${port}`);

    child = spawn(zoteroBin, ["-no-remote", "-profile", profileDir], {
      stdio: "ignore",
      detached: false,
      env: zoteroEnv,
    });
    child.on("error", (err) => {
      spawnError = err;
    });

    // 等待 Zotero 启动、加载插件并暴露 /gloss/eval
    await waitFor(
      async () => {
        if (spawnError) throw spawnError;
        const res = await zoteroEval(
          port,
          "return { ok: Boolean(addon && Zotero.Gloss), version: addon?.version };",
          3000,
        );
        return res?.ok ? res : null;
      },
      { timeoutMs: opts.timeoutMs, intervalMs: 500, label: "Zotero & Gloss /gloss/eval ready" },
    );

    // 1. 启动加载插件（无报错）
    await runScenario("01-startup", "启动加载插件", async () => {
      const info = await zoteroEval(
        port,
        `
        await Zotero.initializationPromise;
        const win = Zotero.getMainWindow();
        if (!win) throw new Error("主窗口尚未创建");
        if (!addon || addon.pluginID !== ${JSON.stringify(PLUGIN_ID)}) throw new Error("pluginID 异常");
        win.focus();
        const root = win.document.getElementById("gloss-root");
        if (!root) throw new Error("未挂载 #gloss-root");
        return { version: addon.version, title: win.document.title, hasPanel: Boolean(addon.panel) };
      `,
      );
      if (info.version !== pkg.version) {
        throw new Error(`插件版本不一致：期望 ${pkg.version}，实际 ${info.version}`);
      }
      await sleep(600);
      const file = "01-startup.png";
      const stats = captureWindow({
        captureScript,
        display: xvfb?.display,
        pid: child.pid,
        outPath: path.join(outDir, file),
        titleContains: "Zotero",
      });
      return {
        detail: `v${info.version} · 主窗口 "${info.title}"`,
        screenshot: file,
        imageStats: stats,
      };
    });

    // 2. 主窗口 Gloss 菜单与偏好设置面板
    await runScenario("02-menu-prefs", "Gloss 菜单与偏好设置", async () => {
      const menu = await zoteroEval(
        port,
        `
        const win = Zotero.getMainWindow();
        const popup = win.document.getElementById("menu_ToolsPopup");
        if (!popup) throw new Error("未找到 menu_ToolsPopup");
        const labels = Array.from(popup.querySelectorAll("menuitem")).map((el) => el.getAttribute("label") || "");
        const glossLabels = labels.filter((l) => l.includes("Gloss") || l.includes("笺注"));
        if (glossLabels.length < 3) throw new Error("Gloss 菜单项数量不足：" + JSON.stringify(glossLabels));
        // 直接使用 Zotero 偏好设置窗口入口并指定 Gloss 面板 ID
        const paneId = "zotero-prefpane-" + ${JSON.stringify(PLUGIN_ID)};
        if (typeof Zotero.Utilities?.Internal?.openPreferences === "function") {
          Zotero.Utilities.Internal.openPreferences(paneId);
        } else if (typeof win.ZoteroPane?.openPreferences === "function") {
          win.ZoteroPane.openPreferences(paneId);
        } else {
          win.openDialog("chrome://zotero/content/preferences/preferences.xhtml", "zotero-prefs", "chrome,titlebar,toolbar,centerscreen,resizable");
        }
        return glossLabels;
      `,
      );

      let lastDiag = null;
      try {
        const prefInfo = await waitFor(
          async () => {
            const res = await zoteroEval(
              port,
              `
              const wins = [];
              const enumWins = Services.wm.getEnumerator(null);
              while (enumWins.hasMoreElements()) {
                const w = enumWins.getNext();
                if (!w?.document) continue;
                const href = w.location?.href || "";
                wins.push({ href, title: w.document.title });
              }
              const mainWin = Zotero.getMainWindow();
              const browsers = mainWin?.document
                ? Array.from(mainWin.document.querySelectorAll("browser")).map((b) => ({
                    src: b.getAttribute("src") || "",
                    href: b.contentWindow?.location?.href || "",
                  }))
                : [];
              const targets = [];
              const enumWins2 = Services.wm.getEnumerator(null);
              while (enumWins2.hasMoreElements()) {
                const w = enumWins2.getNext();
                if (!w?.document) continue;
                if ((w.location?.href || "").includes("pref") || (w.location?.href || "").includes("settings")) {
                  targets.push({ win: w, kind: "window" });
                }
              }
              if (mainWin?.document) {
                for (const b of mainWin.document.querySelectorAll("browser")) {
                  const href = b.contentWindow?.location?.href || "";
                  if (href.includes("pref") || href.includes("settings")) {
                    targets.push({ win: b.contentWindow, kind: "tab" });
                  }
                }
              }
              let matched = null;
              for (const t of targets) {
                const doc = t.win.document;
                const nav = doc.getElementById("categories") || doc.querySelector("richlistbox");
                const paneItems = nav ? Array.from(nav.querySelectorAll("richlistitem, [role='tab'], .category")).map((el) => el.id || el.getAttribute("value") || el.textContent?.trim()) : [];
                const targetItem = nav
                  ? Array.from(nav.querySelectorAll("richlistitem, [role='tab'], .category")).find((el) => {
                      const s = (el.id || "") + " " + (el.getAttribute("value") || "") + " " + (el.getAttribute("aria-label") || "") + " " + (el.textContent || "");
                      return s.toLowerCase().includes("gloss");
                    })
                  : null;
                if (targetItem && nav.selectedItem !== targetItem) {
                  try { nav.selectItem ? nav.selectItem(targetItem) : targetItem.click(); } catch {}
                }
                const iframes = Array.from(doc.querySelectorAll("iframe, browser")).map((f) => {
                  const rect = f.getBoundingClientRect?.();
                  return {
                    src: f.getAttribute("src") || "",
                    href: f.contentWindow?.location?.href || "",
                    readyState: f.contentDocument?.readyState || "",
                    width: rect ? rect.width : 0,
                    height: rect ? rect.height : 0,
                    appKids: f.contentDocument?.getElementById("app")?.children?.length || 0,
                  };
                });
                const readyFrame = iframes.find(
                  (f) =>
                    (f.src.includes("gloss/content/settings.html") ||
                      f.href.includes("gloss/content/settings.html")) &&
                    f.readyState === "complete" &&
                    f.width > 100 &&
                    f.height > 100 &&
                    f.appKids > 0,
                );
                if (readyFrame) {
                  matched = { kind: t.kind, title: doc.title || mainWin.document.title, children: readyFrame.appKids };
                  break;
                }
              }
              return { matched, diag: { wins, browsers, targetCount: targets.length } };
            `,
            );
            lastDiag = res?.diag || null;
            return res?.matched || null;
          },
          { timeoutMs: 20_000, intervalMs: 400, label: "Gloss preference pane loaded" },
        ).catch((err) => {
          throw new Error(`${err.message}\n  diag=${JSON.stringify(lastDiag)}`);
        });

        const flushPrefsPaint = async () => {
          await zoteroEval(
            port,
            `
            const raf = (w) => new Promise((r) => (w?.requestAnimationFrame ? w.requestAnimationFrame(() => r()) : r()));
            const mainWin = Zotero.getMainWindow();
            const hosts = [mainWin];
            const enumWins = Services.wm.getEnumerator(null);
            while (enumWins.hasMoreElements()) {
              const w = enumWins.getNext();
              if (w?.document && ((w.location?.href || "").includes("pref") || (w.location?.href || "").includes("settings"))) {
                hosts.push(w);
              }
            }
            if (mainWin?.document) {
              for (const b of mainWin.document.querySelectorAll("browser")) {
                const href = b.contentWindow?.location?.href || "";
                if (href.includes("pref") || href.includes("settings")) hosts.push(b.contentWindow);
              }
            }
            for (const h of hosts) {
              try {
                if (h !== mainWin) h.focus?.();
              } catch {}
              for (const f of h.document?.querySelectorAll?.("iframe, browser") || []) {
                const fhref = (f.getAttribute("src") || "") + " " + (f.contentWindow?.location?.href || "");
                if (fhref.includes("gloss/content/settings.html")) {
                  await raf(f.contentWindow);
                  await raf(f.contentWindow);
                }
              }
              await raf(h);
              await raf(h);
            }
            await raf(mainWin);
            await raf(mainWin);
          `,
          );
        };

        // Xvfb 软渲染下双层嵌套 iframe 首次绘制可能晚于 DOM readyState=complete；
        // 先聚焦偏好窗口并冲刷多帧 rAF 再截图，仅在截图校验失败（如偶发黑块）时短暂等待重试。
        await flushPrefsPaint();
        await sleep(500);
        const file = "02-menu-prefs.png";
        let stats = null;
        let lastCapErr = null;
        const maxAttempts = 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            stats = captureWindow({
              captureScript,
              display: xvfb?.display,
              pid: child.pid,
              outPath: path.join(outDir, file),
              titleContains: prefInfo.kind === "window" ? "设置" : "Zotero",
            });
            lastCapErr = null;
            break;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            lastCapErr = err;
            if (!msg.includes("截图校验失败") || attempt === maxAttempts) {
              throw new Error(`${msg}（共尝试 ${attempt} 次）`);
            }
            await flushPrefsPaint().catch(() => {});
            await sleep(600);
          }
        }
        if (lastCapErr) throw lastCapErr;
        return {
          detail: `菜单项：${menu.join(" / ")} · ${prefInfo.kind}`,
          screenshot: file,
          imageStats: stats,
        };
      } finally {
        await zoteroEval(
          port,
          `
          const mainWin = Zotero.getMainWindow();
          const enumWins = Services.wm.getEnumerator(null);
          while (enumWins.hasMoreElements()) {
            const w = enumWins.getNext();
            if (w !== mainWin && (w.location?.href || "").includes("pref")) {
              w.close();
            }
          }
          const tab = Array.from(mainWin.Zotero_Tabs?._tabs || []).find((t) => (t.title || "").includes("设置") || (t.type || "") === "preferences");
          if (tab) mainWin.Zotero_Tabs.close(tab.id);
        `,
        ).catch(() => {});
      }
    });

    // 3. 导入动态样例 PDF 并校验阅读器工具栏注入
    await runScenario("03-pdf-reader", "样例 PDF 阅读器与工具栏注入", async () => {
      createdItem = await zoteroEval(
        port,
        `
        const parent = new Zotero.Item("journalArticle");
        parent.setField("title", "Gloss Smoke Test Paper");
        parent.setField("abstractNote", "This survey compares scheduling algorithms.");
        const parentID = await parent.saveTx();
        const att = await Zotero.Attachments.importFromFile({
          file: ${JSON.stringify(samplePdfPath)},
          parentItemID: parentID,
        });
        const reader = await Zotero.Reader.open(att.id);
        // 显式激活阅读器标签页，避免停留在文库/设置标签页
        const mainWin = Zotero.getMainWindow();
        if (reader?.tabID && mainWin?.Zotero_Tabs?.select) {
          mainWin.Zotero_Tabs.select(reader.tabID);
        }
        return { libraryID: parent.libraryID, itemKey: parent.key, attachmentKey: att.key, parentID, attachmentID: att.id, tabID: reader?.tabID || "" };
      `,
      );

      const readerInfo = await waitFor(
        () =>
          zoteroEval(
            port,
            `
            const mainWin = Zotero.getMainWindow();
            const reader = Zotero.Reader.getByTabID?.(mainWin.Zotero_Tabs.selectedID) || Zotero.Reader._readers?.[0];
            if (!reader) return null;
            const outerDoc = reader._iframeWindow?.document;
            const innerWin = reader._internalReader?._primaryView?._iframeWindow;
            const innerDoc = innerWin?.document;
            if (!outerDoc) return null;
            const tb = outerDoc.querySelector(".gloss-toolbar") || innerDoc?.querySelector(".gloss-toolbar");
            const canvas = innerDoc?.querySelector("canvas") || outerDoc.querySelector("canvas");
            const pages = innerDoc?.querySelectorAll(".page").length || outerDoc.querySelectorAll(".page").length;
            if (!canvas || pages < 1 || !tb) return null;
            return { hasToolbar: true, hasCanvas: true, pages, selectedType: mainWin.Zotero_Tabs.selectedType };
          `,
          ),
        { timeoutMs: 25_000, intervalMs: 400, label: "PDF reader & canvas ready" },
      );

      await zoteroEval(
        port,
        "addon.panel?.hide(); await new Promise(r => Zotero.getMainWindow().requestAnimationFrame(() => Zotero.getMainWindow().requestAnimationFrame(r)));",
      );
      await sleep(700);
      const file = "03-pdf-reader.png";
      const stats = captureWindow({
        captureScript,
        display: xvfb?.display,
        pid: child.pid,
        outPath: path.join(outDir, file),
        titleContains: "Zotero",
      });
      return {
        detail: `附件 #${createdItem.attachmentID} · 页数 ${readerInfo.pages} · 工具栏=${readerInfo.hasToolbar} · tab=${readerInfo.selectedType}`,
        screenshot: file,
        imageStats: stats,
      };
    });

    // 4. 打开聊天侧栏并校验 chat.html iframe 挂载
    await runScenario("04-chat-panel", "聊天侧栏 iframe 挂载", async () => {
      const chatInfo = await waitFor(
        () =>
          zoteroEval(
            port,
            `
            addon.panel?.show();
            const win = Zotero.getMainWindow();
            const panel = win.document.querySelector("#gloss-root .gl-panel");
            const frame = win.document.querySelector("#gloss-root iframe.gl-frame");
            if (!panel || panel.hidden || !frame) return null;
            const app = frame.contentDocument?.getElementById("app");
            if (!app || app.children.length === 0) return null;
            const chips = [...app.querySelectorAll(".suggestions .gl-chip")];
            if (chips.length !== 3 || chips[0].textContent.trim() !== "梳理流派") return null;
            const boxes = chips.map(chip => chip.getBoundingClientRect());
            if (boxes.some((box, i) => !box.width || box.left < 0 || box.right > frame.clientWidth ||
              boxes.slice(i + 1).some(other => box.right > other.left && box.bottom > other.top))) return null;
            return { children: app.children.length, mode: panel.getAttribute("data-mode") };
          `,
          ),
        { timeoutMs: 15_000, intervalMs: 300, label: "chat.html mounted" },
      );

      await sleep(600);
      const toolbar = await zoteroEval(
        port,
        `
        const win = Zotero.getMainWindow();
        const doc = Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID)._iframeWindow.document;
        const pages = doc.querySelector(${JSON.stringify(DOCKED_TOOLBAR_SELECTORS.pageCount)}) || doc.getElementById("numPages");
        const button = doc.querySelector(${JSON.stringify(DOCKED_TOOLBAR_SELECTORS.toolButton)});
        const label = pages?.getBoundingClientRect();
        const tool = button?.getBoundingClientRect();
        if (!label?.width || !tool?.width) return null;
        return { pageRight: label.right, buttonLeft: tool.left };
      `,
      );
      if (!toolbar || toolbar.pageRight > toolbar.buttonLeft) {
        throw new Error(`PDF 总页数与批注按钮重叠或不可测量：${JSON.stringify(toolbar)}`);
      }
      const file = "04-chat-panel.png";
      const stats = captureWindow({
        captureScript,
        display: xvfb?.display,
        pid: child.pid,
        outPath: path.join(outDir, file),
        titleContains: "Zotero",
      });
      return {
        detail: `mode=${chatInfo.mode} · #app 子节点 ${chatInfo.children}`,
        screenshot: file,
        imageStats: stats,
      };
    });

    // 5. 注入确定性脉络数据并打开文章脉络面板
    const readerShot = (screenshot) => ({
      screenshot,
      imageStats: captureWindow({
        captureScript,
        display: xvfb?.display,
        pid: child.pid,
        outPath: path.join(outDir, screenshot),
        titleContains: "Zotero",
      }),
    });
    const inReader = (code) =>
      zoteroEval(
        port,
        `
        const win = Zotero.getMainWindow();
        const reader = Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID);
        const doc = reader._iframeWindow.document;
        const pdf = reader._internalReader._primaryView._iframeWindow;
        const dx = pdf.mozInnerScreenX - win.mozInnerScreenX;
        const dy = pdf.mozInnerScreenY - win.mozInnerScreenY;
        const mouse = (type, x, y) => win.windowUtils.sendMouseEvent(type, x + dx, y + dy, 0, 1, 0);
        const toggle = doc.querySelector(".glo-marks-toggle");
        const selectionButtons = () => Array.from(doc.querySelectorAll(".gl-sel-btn"))
          .filter(el => el.getBoundingClientRect().width > 0);
        const visibleLine = selector => Array.from(win.document.querySelectorAll(selector))
          .map(line => line.getBoundingClientRect())
          .find(rect => rect.width > 0 && rect.y > dy && rect.y < win.innerHeight);
        const checkUnderline = (selector, opacity) => {
          const style = win.getComputedStyle(win.document.querySelector(selector));
          if (style.stroke !== style.color || Number(style.strokeOpacity) !== opacity || parseFloat(style.strokeWidth) !== (selector === ".glo-guide-mark" ? 2.5 : 1))
            throw new Error("下划线颜色或粗细异常：" + [selector, style.stroke, style.color, style.strokeOpacity, style.strokeWidth]);
        };
        const checkBounds = el => {
          const rect = el.getBoundingClientRect();
          const view = el.ownerDocument.defaultView;
          if (rect.left < 0 || rect.top < 0 || rect.right > view.innerWidth || rect.bottom > view.innerHeight ||
              el.scrollWidth > el.clientWidth + 1) throw new Error("控件超出可见区域：" + el.className);
        };
        ${code}
    `,
      );
    const untilReader = (code, label) =>
      waitFor(() => inReader(code), { label, intervalMs: 100, timeoutMs: 5000 });
    await runScenario("05-outline-gutter", "文章脉络面板渲染", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const sampleOutline = buildSampleOutline();
      const outlineInfo = await zoteroEval(
        port,
        `
        // 脉络缓存键跟随 PDF 附件（见 OutlineGutter.attach），优先使用附件 ref
        const ref = { libraryID: ${JSON.stringify(createdItem.libraryID)}, itemKey: ${JSON.stringify(createdItem.attachmentKey || createdItem.itemKey)} };
        const key = ref.libraryID + "/" + ref.itemKey;
        const outline = ${JSON.stringify(sampleOutline)};
        addon.panel?.hide();
        addon.outline.states.set(key, { status: "ready", outline });
        const doc = Zotero.Reader.getByTabID(Zotero.getMainWindow().Zotero_Tabs.selectedID)._iframeWindow.document;
        const initiallyOpen = !!doc.querySelector("#sidebarContainer");
        doc.querySelector(initiallyOpen ? "#viewGlossOutline" : "#sidebarToggle").click();
        addon.outline.changes.emit({ key, state: { status: "ready", outline } });
        return {
          key,
          sections: outline.sections.length,
          gutterCtxKey: addon.gutter?.ctx?.ref ? (addon.gutter.ctx.ref.libraryID + "/" + addon.gutter.ctx.ref.itemKey) : null,
        };
      `,
      );

      let lastGutterDiag = null;
      const domInfo = await waitFor(
        async () => {
          const res = await zoteroEval(
            port,
            `
            const win = Zotero.getMainWindow();
            const mainGutter = win.document.querySelector(".glo-gutter");
            const reader = Zotero.Reader.getByTabID?.(win.Zotero_Tabs.selectedID) || Zotero.Reader._readers?.[0];
            const readerDoc = reader?._iframeWindow?.document;
            const sidebarTab = readerDoc?.querySelector("#viewGlossOutline");
            const sidebarHost = readerDoc?.querySelector("#glossOutlineView");
            const sidebarGutter = sidebarHost?.querySelector(".glo-gutter");
            const gutter = sidebarGutter || mainGutter;
            const text = gutter?.textContent || "";
            const inSidebar = Boolean(sidebarGutter);
            const sidebarActive = readerDoc?.querySelector("#sidebarContainer")?.getAttribute("data-gloss-active") === "true";
            const ready = Boolean(gutter && !gutter.hidden && (!inSidebar || sidebarActive) && (text.includes("摘要拆解") || text.includes("本文方法")));
            const g = addon.gutter;
            return {
              ready,
              textLen: text.length,
              mode: inSidebar ? "sidebar" : "overlay",
              diag: {
                hasGutter: Boolean(gutter),
                inSidebar,
                hasSidebarTab: Boolean(sidebarTab),
                sidebarActive,
                gutterMode: g?.mode,
                sidebarMounted: g?.sidebarMounted,
                gutterParentId: g?.gutter?.parentElement?.id || null,
                gutterParentClass: g?.gutter?.parentElement?.className || null,
                gutterHidden: g?.gutter?.hidden,
                gutterTextLen: g?.gutter?.textContent?.length || 0,
                gutterOwnerEqReader: g?.gutter?.ownerDocument === readerDoc,
                panelExists: Boolean(sidebarHost),
                panelKids: sidebarHost?.children?.length ?? -1,
                textSample: text.slice(0, 120),
                outlineVisible: addon.getSettings().outlineVisible,
              },
            };
          `,
          );
          lastGutterDiag = res?.diag || null;
          return res?.ready ? { textLen: res.textLen } : null;
        },
        { timeoutMs: 12_000, intervalMs: 300, label: "outline gutter rendered" },
      ).catch((err) => {
        throw new Error(
          `${err.message}\n  ctx=${JSON.stringify(outlineInfo)} diag=${JSON.stringify(lastGutterDiag)}`,
        );
      });

      await sleep(600);
      // 校验原生侧栏排序、无 MutationObserver 自激死循环、以及原生 tab 来回切换
      const sidebarHealth = await zoteroEval(
        port,
        `
        const win = Zotero.getMainWindow();
        const reader = Zotero.Reader.getByTabID?.(win.Zotero_Tabs.selectedID) || Zotero.Reader._readers?.[0];
        const readerDoc = reader?._iframeWindow?.document;
        const tabBtn = readerDoc?.querySelector("#viewGlossOutline");
        const container = readerDoc?.querySelector("#sidebarContainer");
        const panel = readerDoc?.querySelector("#glossOutlineView");
        const gutter = panel?.querySelector(".glo-gutter");
        const tabOrder = tabBtn ? reader._iframeWindow.getComputedStyle(tabBtn).order : "";
        const gutterHeight = gutter ? Math.round(gutter.getBoundingClientRect().height) : 0;

        const child = gutter?.querySelector(".glo-d1 > .glo-row");
        const title = child?.querySelector(".glo-title-text");
        const badges = child?.querySelector(".glo-badges");
        if (!title?.clientWidth || badges?.children.length !== 3 ||
            badges.getBoundingClientRect().top < title.getBoundingClientRect().bottom ||
            child.scrollWidth > child.clientWidth ||
            [title, badges].some(el => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight))
          throw new Error("脉络二级节点标题或标签缺失、重叠或截断");

        const styleOf = el => reader._iframeWindow.getComputedStyle(el);
        const checkSections = () => {
          const rows = gutter.querySelectorAll(".glo-d0 > .glo-row");
          const colors = Array.from(rows, row => {
            const color = styleOf(row.querySelector(".glo-title-text")).color;
            const rgb = color.match(/^rgb[(]([0-9]+), ([0-9]+), ([0-9]+)[)]$/);
            if (rgb && rgb[1] === rgb[2] && rgb[2] === rgb[3])
              throw new Error("章节标题退化为灰度：" + color);
            if (styleOf(row.querySelector(".glo-num")).color !== color)
              throw new Error("章节编号与标题颜色不一致：" + color);
            return color;
          });
          if (styleOf(badges.firstElementChild).color !== colors[0]) throw new Error('二级标签未继承章节颜色');
          if (new Set(colors).size < 3 || colors.includes(styleOf(title).color))
            throw new Error("摘要、方法、结论和二级标题未分色：" + colors);
          return colors.join(" / ");
        };
        const accent = checkSections();
        const tokens = readerDoc.getElementById("gloss-tokens-css")?.sheet;
        if (tokens && !tokens.disabled) {
          tokens.disabled = true;
          try {
            checkSections();
          } finally {
            tokens.disabled = false;
          }
        }
        const gutterWidth = gutter.clientWidth;
        const titleLines = Math.round(title.clientHeight / parseFloat(styleOf(title).lineHeight));

        // 统计 1s 内（跨越多次 300ms tick）的 DOM mutation 数量，验证无 60Hz 自激死循环
        let mutations = 0;
        const mo = new reader._iframeWindow.MutationObserver((recs) => { mutations += recs.length; });
        mo.observe(readerDoc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
        await new Promise((r) => setTimeout(r, 1000));
        mo.disconnect();

        const native = readerDoc.querySelector("#sidebarToggle");
        const gloss = readerDoc.querySelector('.gloss-toolbar button[title="文章脉络"]');
        const frame = () => new Promise(r => reader._iframeWindow.requestAnimationFrame(r));
        const visible = el => el?.getBoundingClientRect().height > 0;
        const checkGloss = () => {
          const c = readerDoc.querySelector("#sidebarContainer");
          const g = c?.querySelector("#glossOutlineView .glo-gutter");
          const tab = c?.querySelector("#viewGlossOutline");
          const tabs = Array.from(c?.querySelectorAll(".sidebar-toolbar .start button") || []).filter(visible);
          const rtl = readerDoc.dir === "rtl";
          const misplaced = tab && tabs.some(b => rtl
            ? b.getBoundingClientRect().left < tab.getBoundingClientRect().left
            : b.getBoundingClientRect().left > tab.getBoundingClientRect().left);
          if (misplaced || !visible(g) || !visible(tab) || !g.textContent.includes("摘要拆解") ||
              c.getAttribute("data-gloss-active") !== "true" ||
              Array.from(c.querySelectorAll("#sidebarContent > :not(#glossOutlineView), #j-outline-toolbar, #j-bookmark-toolbar")).some(visible)) {
            throw new Error("脉络未显示或混入其他视图");
          }
        };
        const toggle = async (button, open) => {
          button.click();
          for (let i = 0; i < 60; i++) {
            await frame();
            if (!!readerDoc.querySelector("#sidebarContainer") !== open) continue;
            if (open) checkGloss();
            await new Promise(r => setTimeout(r, 400));
            if (open) checkGloss();
            if (!!readerDoc.querySelector("#sidebarContainer") !== open || Zotero.Reader._sidebarOpen !== open) {
              throw new Error("侧栏 DOM 与宿主开关状态不一致");
            }
            return;
          }
          throw new Error("侧栏开关超时 " + button.outerHTML);
        };
        checkGloss();
        readerDoc.querySelector("#viewOutline").click();
        await frame();
        if (visible(panel) || !readerDoc.querySelector("#viewOutline.active") || !container.querySelector("#sidebarContent > .viewWrapper:not(.hidden):not(#glossOutlineView)")) {
          throw new Error("切回原生大纲失败");
        }
        gloss.click();
        await frame();
        checkGloss();
        gloss.click();
        await frame();
        if (!visible(container) || visible(panel)) throw new Error("误关原先展开的原生侧栏");
        tabBtn.click();
        await frame();
        checkGloss();
        await toggle(native, false);
        await toggle(native, true);
        await toggle(native, false);
        await toggle(gloss, true);
        await toggle(gloss, false);
        await toggle(native, true);
        return { tabOrder, gutterHeight, gutterWidth, titleLines, accent, mutations };
      `,
      );
      if (sidebarHealth.tabOrder !== "999") {
        throw new Error(`#viewGlossOutline CSS order 异常：${JSON.stringify(sidebarHealth)}`);
      }
      if (sidebarHealth.gutterHeight < 120) {
        throw new Error(`脉络侧栏高度异常：${JSON.stringify(sidebarHealth)}`);
      }
      if (sidebarHealth.mutations >= 20) {
        throw new Error(
          `检测到阅读器 MutationObserver 高频自激（疑似卡顿死循环）：${JSON.stringify(sidebarHealth)}`,
        );
      }
      await inReader(`
        if (toggle.dataset.on !== "true") toggle.click();
      `);
      await untilReader('return visibleLine(".glo-mark-line");', "首页重点句下划线");
      await untilReader('return toggle.textContent === "重点 4/4";', "重点计数完成");
      await inReader(`
        if (win.document.querySelector(".glo-marks g :is(rect, circle, path)"))
          throw new Error("常驻重点包含色块、圆点或曲线");
        checkUnderline(".glo-mark-line", 0.7);
        const line = visibleLine(".glo-mark-line");
        mouse("mousemove", line.left + line.width / 2 - dx, line.top - 4 - dy);
      `);
      await sleep(600);
      await inReader(`
        if (win.document.querySelector(".glo-pop:not([hidden])")) throw new Error("悬停重点出现浮卡");
        const kept = [toggle, doc.querySelector(".glo-head"), doc.querySelector(".glo-body")];
        const look = () => {
          const style = doc.defaultView.getComputedStyle(toggle);
          return [style.color, style.backgroundColor, toggle.getAttribute("aria-pressed")];
        };
        const shown = look();
        toggle.click();
        if (kept.some(el => !el.isConnected)) throw new Error("切换重点重建了顶栏或脉络树");
        const hidden = look();
        if (shown.some((v, i) => v === hidden[i]) || !toggle.title.includes("已隐藏"))
          throw new Error("重点开关两态不可区分：" + [shown, hidden, toggle.title].join(" | "));
      `);
      await untilReader(
        'return toggle.dataset.on === "false" && !visibleLine(".glo-mark-line");',
        "关闭重点",
      );
      await inReader('doc.querySelector(".glo-d0 > .glo-row .glo-chip").click();');
      await untilReader('return visibleLine(".glo-guide-mark");', "跳转引导下划线");
      await inReader(`
        const row = doc.querySelector(".glo-d0.glo-active > .glo-row");
        const chip = row?.querySelector('.glo-chip[aria-current="location"]');
        if (!chip?.clientHeight) throw new Error("选中的页码索引不可见");
        const background = el => doc.defaultView.getComputedStyle(el).backgroundColor;
        if ([row, chip].some(el => background(el) === "rgba(0, 0, 0, 0)") ||
            background(chip) === background(doc.querySelector(".glo-d1 .glo-chip")))
          throw new Error("页码索引或所在行未高亮：" + [background(row), background(chip)]);
        checkUnderline(".glo-guide-mark", 1);
        if (win.document.querySelector(".glo-guide g :is(rect, circle, path)"))
          throw new Error("跳转引导包含色块、圆点或曲线");
      `);
      return {
        detail: `注入 ${outlineInfo.sections} 个章节 · DOM 文本 ${domInfo.textLen} 字 · ${sidebarHealth.gutterWidth}×${sidebarHealth.gutterHeight}px · 标题 ${sidebarHealth.titleLines} 行 · ${sidebarHealth.accent} · order=${sidebarHealth.tabOrder} · mo=${sidebarHealth.mutations}/s · 原生和脉络按钮开关通过`,
        ...readerShot("05-outline-gutter.png"),
      };
    });

    const selectionLabels = {};
    await runScenario("05-reverse", "点击下划线反查对应脉络", async () => {
      await untilReader('return !visibleLine(".glo-guide-mark");', "跳转引导消退");
      await inReader("toggle.click();");
      await untilReader(
        'return visibleLine(".glo-mark-item:nth-of-type(2) .glo-mark-line");',
        "常驻细线",
      );
      await inReader(`
        const line = visibleLine(".glo-mark-item:nth-of-type(2) .glo-mark-line");
        const x = line.left + line.width / 2 - dx;
        const y = line.top - dy;
        mouse("mousedown", x, y);
        mouse("mouseup", x, y);
      `);
      await untilReader(
        `
        const row = doc.querySelector(".glo-d1.glo-active.glo-flash > .glo-row");
        return row && doc.defaultView.getComputedStyle(row).boxShadow !== "none" && !!visibleLine(".glo-guide-mark");
      `,
        "对应行和原文同步强调",
      );
      await sleep(350);
      return readerShot("05-reverse.png");
    });

    await runScenario("05a-selection", "重点下划线与划词浮条", async () => {
      await untilReader('return !visibleLine(".glo-guide-mark");', "跳转引导消退");
      await inReader('if (toggle.dataset.on !== "true") toggle.click();');
      await untilReader('return visibleLine(".glo-mark-line");', "恢复首页重点句下划线");

      // 从 PDF 文本层定位样例标题，经 Gecko 实际拖选，触发 Zotero 原生划词浮条。
      await inReader(`
        const line = Array.from(pdf.document.querySelectorAll(".textLayer span"))
          .find(el => el.textContent.includes("Introduction"));
        if (!line) throw new Error("样例 PDF 缺少 Introduction 标题");
        const rect = line.getBoundingClientRect();
        const y = rect.y + rect.height / 2;
        mouse("mousedown", rect.left + 2, y);
        mouse("mousemove", rect.right - 2, y);
        mouse("mouseup", rect.right - 2, y);
      `);
      await untilReader(
        'return doc.querySelector(".gl-sel-btn")?.getBoundingClientRect().width;',
        "划词浮条展开",
      );
      const shot = readerShot("05a-selection.png");
      selectionLabels.primary = await inReader(`
        return selectionButtons().map(el => el.textContent.trim());
      `);
      await inReader(`
        const head = doc.querySelector(".glo-head");
        const selection = selectionButtons();
        if (!selection.length) throw new Error("划词浮条没有可见按钮");
        checkBounds(head);
        const native = doc.querySelector("#sidebarContainer .sidebar-toolbar");
        const dimensions = el => {
          const style = doc.defaultView.getComputedStyle(el);
          return [el.getBoundingClientRect().height, parseFloat(style.paddingLeft), parseFloat(style.paddingRight)];
        };
        const target = dimensions(native);
        const current = dimensions(head);
        if (!current.every((v, i) => Math.abs(v - target[i]) < 0.5))
          throw new Error("顶栏高度或左右内边距不一致，原生 " + target + "，脉络 " + current);
        const top = toggle.getBoundingClientRect().top;
        for (const button of head.querySelectorAll("button")) {
          checkBounds(button);
          const rect = button.getBoundingClientRect();
          if (Math.abs(rect.top - top) > 1 || rect.right > head.getBoundingClientRect().right + 1)
            throw new Error("顶栏换行或按钮溢出：" + button.title);
        }
        const metrics = el => {
          const style = doc.defaultView.getComputedStyle(el);
          return [el.getBoundingClientRect().height, parseFloat(style.fontSize), parseFloat(style.borderRadius),
            parseFloat(doc.defaultView.getComputedStyle(el.parentElement).columnGap)];
        };
        const expected = metrics(toggle);
        for (const button of selection) {
          const actual = metrics(button);
          if (!actual.every((v, i) => Math.abs(v - expected[i]) < 0.5))
            throw new Error("按钮高度、字号、圆角、间距不一致，重点 " + expected + "，划词 " + actual);
          checkBounds(button);
        }
      `);
      return { detail: selectionLabels.primary.join(" / "), ...shot };
    });

    await runScenario("05a-more", "划词更多操作", async () => {
      selectionLabels.more = await inReader(`
        selectionButtons().find(el => el.textContent.trim() === "更多")?.click();
        const buttons = selectionButtons();
        if (!buttons.some(el => el.textContent.trim() === "返回")) throw new Error("划词更多操作未展开");
        buttons.forEach(checkBounds);
        return buttons.map(el => el.textContent.trim());
      `);
      return { detail: selectionLabels.more.join(" / "), ...readerShot("05a-more.png") };
    });

    await runScenario("05a-annotate", "划词批注编辑器展开态", async () => {
      // 只在展开的同步调用内替换标签来源，不向样例 PDF 写入批注。
      await inReader(`
        selectionButtons().find(el => el.textContent.trim() === "返回").click();
        const attachment = Zotero.Items.get(reader.itemID);
        const names = ["作者原文", "AI辅助", "S1-2", "实验事实", "Retrieval-augmented generation for knowledge-intensive tasks", "引"];
        attachment.getAnnotations = () => [{ getTags: () => names.map(tag => ({ tag })) }];
        try {
          selectionButtons().find(el => el.textContent.trim() === "批注").click();
        } finally {
          delete attachment.getAnnotations;
        }
        doc.querySelector('.gl-sel-swatch[aria-label="核心结论"]').click();
        doc.querySelector(".gl-sel-tag").click();
      `);
      const checkEditor = () =>
        inReader(`
          const rect = el => el.getBoundingClientRect();
          const all = selector => Array.from(doc.querySelectorAll(".gl-sel-editor " + selector));
          const near = (a, b) => Math.abs(a - b) < 0.6;
          const editor = rect(doc.querySelector(".gl-sel-editor"));
          const popup = rect(doc.querySelector(".selection-popup"));
          const toolbar = rect(doc.querySelector(".gl-sel-grid"));
          if (!near(editor.left, toolbar.left) || !near(editor.right, toolbar.right) || editor.right > popup.right)
            throw new Error("批注编辑器未与顶行对齐或撑宽弹窗");

          const swatches = all(".gl-sel-swatch");
          const pressed = swatches.filter(el => el.getAttribute("aria-pressed") === "true");
          if (swatches.length !== 5 || pressed.length !== 1 || pressed[0].getAttribute("aria-label") !== "核心结论")
            throw new Error("颜色选中态异常");
          for (const el of swatches) {
            const box = rect(el);
            const style = doc.defaultView.getComputedStyle(el);
            const inset = ["Top", "Right", "Bottom", "Left"].map(side => parseFloat(style["padding" + side]));
            // 内容区即色点：四边等距才与选中环同心。
            if (!near(box.width, box.height) || !near(box.top, rect(swatches[0]).top) || inset.some(v => !near(v, inset[0])))
              throw new Error("色点非正圆、未对齐或与选中环不同心：" + el.title);
          }
          const paletteCenter = (rect(swatches[0]).left + rect(swatches[4]).right) / 2;
          if (!near(paletteCenter, (editor.left + editor.right) / 2)) throw new Error("色点行未居中");

          const [tags, note] = all("input").map(rect);
          if (!near(tags.height, note.height) || [tags, note].some(r => !near(r.left, editor.left) || !near(r.right, editor.right)))
            throw new Error("标签与评论输入框尺寸不一致");

          const pills = all(".gl-sel-tag");
          const rows = new Set(pills.map(el => Math.round(rect(el).top)));
          if (pills.length !== 6 || rows.size > 4) throw new Error("标签建议未横向换行排列");
          for (const el of pills) {
            const box = rect(el);
            if (box.left < editor.left - 1 || box.right > editor.right + 1 || box.width > editor.width * 0.8)
              throw new Error("标签建议溢出或占满整行：" + el.textContent);
            if (!el.title.includes(el.textContent)) throw new Error("标签建议缺少完整名称提示");
          }

          const saves = all(".gl-sel-btn");
          const [highlight, underline] = saves.map(rect);
          if (saves.length !== 2 || !near(highlight.top, underline.top) || !near(highlight.width, underline.width) || !near(underline.right, editor.right))
            throw new Error("保存按钮未对齐");
          [...all("input"), ...saves].forEach(checkBounds);
          return doc.querySelector(".gl-sel-editor input").value;
        `);
      const waitForEditor = async () => {
        let previous;
        await waitFor(
          async () => {
            const bounds = await inReader(`
            const popup = doc.querySelector(".selection-popup").getBoundingClientRect();
            const frame = reader._iframe.getBoundingClientRect();
            const left = popup.left + frame.left;
            const top = popup.top + frame.top;
            const holes = win.document.querySelectorAll('.glo-marks mask rect[fill="black"]');
            const covered = Array.from(holes).some(el => {
              const [x, y, width, height] = ["x", "y", "width", "height"].map(name => Number(el.getAttribute(name)));
              return x <= left && y <= top && x + width >= left + popup.width && y + height >= top + popup.height;
            });
            const input = doc.querySelector(".gl-sel-editor input");
            const r = input.getBoundingClientRect();
            if (!covered) throw new Error("重点线遮罩未覆盖批注弹窗");
            if (!visibleLine(".glo-mark-line")) throw new Error("未显示重点线");
            if (doc.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== input)
              throw new Error("输入框被遮挡");
            return [left, top, popup.width, popup.height].join(",");
          `);
            const stable = bounds && previous === bounds;
            previous = bounds;
            return stable;
          },
          {
            label: "批注弹窗位置稳定、输入框可点击且重点线遮罩覆盖弹窗",
            intervalMs: 50,
            timeoutMs: 5000,
          },
        );
      };
      await waitForEditor();
      const tag = await checkEditor();
      if (tag !== "作者原文") throw new Error("点选标签建议未写入标签框：" + tag);
      const shot = readerShot("05a-annotate.png");
      const scheme = await inReader(`
        const before = doc.documentElement.getAttribute("data-color-scheme");
        doc.documentElement.setAttribute("data-color-scheme", "dark");
        return before;
      `);
      try {
        await waitForEditor();
        await checkEditor();
        readerShot("05a-annotate-dark.png");
      } finally {
        await inReader(`
          const before = ${JSON.stringify(scheme)};
          if (before === null) doc.documentElement.removeAttribute("data-color-scheme");
          else doc.documentElement.setAttribute("data-color-scheme", before);
        `);
      }
      return { detail: "5 色点 / 6 标签 / 深浅色", ...shot };
    });

    await runScenario("05b-outline-menu", "脉络更多菜单", async () => {
      await inReader(`
        mouse("mousedown", 10, 10);
        mouse("mouseup", 10, 10);
        doc.querySelector('.glo-head [aria-label="脉络操作"]').click();
      `);
      await untilReader(
        `
        const menu = win.document.querySelector(".glo-menu:not([hidden])");
        return !!menu?.getBoundingClientRect().width && !doc.querySelector(".gl-sel-wrap");
      `,
        "脉络更多菜单展开",
      );
      const shot = readerShot("05b-outline-menu.png");
      await inReader(`
        const menu = win.document.querySelector(".glo-menu:not([hidden])");
        checkBounds(menu);
        const model = menu.querySelector(".glo-model-btn");
        const effort = menu.querySelector(".glo-effort-btn, .glo-effort-fixed");
        if (!model?.getBoundingClientRect().width || !effort?.getBoundingClientRect().width)
          throw new Error("更多菜单缺少模型或思考档位");
        checkBounds(model);
        checkBounds(effort);
        doc.querySelector('.glo-head [aria-label="脉络操作"]').click();
      `);
      return shot;
    });

    // 6. 打开独立设置窗口
    await runScenario("06-local-tools", "本机工具默认关闭", async () => {
      await zoteroEval(port, "addon.openSettings();");
      try {
        await waitFor(
          () =>
            zoteroEval(
              port,
              `
          const doc=Services.wm.getMostRecentWindow("gloss:settings")?.document;
          const tab=Array.from(doc?.querySelectorAll("nav button")||[]).find(el=>el.textContent===${JSON.stringify(groupLabels.local)});
          if (!tab) return false;
          if(tab.getAttribute("aria-pressed")!=="true"){tab.click();return false}
          const box=doc.querySelector("#local-tools");
          if(!box?.getBoundingClientRect().width)return false;
          box.scrollIntoView({block:"center",behavior:"instant"});
          return box.querySelector("input").checked===false && box.querySelector("textarea").value==="" && box.textContent.includes("发送给模型");
        `,
            ),
          { timeoutMs: 15000, intervalMs: 300, label: "工具权限与工作区设置默认关闭及授权提示" },
        );
        await sleep(250);
        const file = "06-local-tools.png";
        const stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Gloss 设置",
        });
        return { detail: "未启用，授权目录为空", screenshot: file, imageStats: stats };
      } finally {
        await zoteroEval(port, 'Services.wm.getMostRecentWindow("gloss:settings")?.close();');
      }
    });

    if (process.platform === "linux") {
      await runScenario("06-local-read", "pi 本机读取与撤权", async () => {
        const root = await mkdtemp(path.join(tmpRoot, "local-"));
        const file = path.join(root, "sample.txt");
        await writeFile(file, "只读样本", "utf8");
        const ok = await zoteroEval(
          port,
          `
          const ref = {libraryID: ${JSON.stringify(createdItem.libraryID)},itemKey: ${JSON.stringify(createdItem.itemKey)}};
          const rt=await addon.sessions.open(await addon.sessions.activeSessionId(ref,true));
          const find=()=>rt.agent.state.tools.find(t=>t.name==="read");
          if(find())throw new Error("默认暴露了本机工具");
          const params={path:${JSON.stringify(file)}};
          let read;
          try {
            addon.saveSettings({localToolRoots:${JSON.stringify(root)},localToolsEnabled:true});
            read=find();
            if(!read)throw new Error("授权后没有注册 read");
            const result=await read.execute("smoke",params);
            if(result.content[0]?.text!=="只读样本")throw new Error("未读到授权样本");
          }finally{
            addon.saveSettings({localToolsEnabled:false,localToolRoots:""});
          }
          if(find())throw new Error("撤权后仍暴露 read");
          try{await read.execute("revoked",params)}catch{return true}
          return false;
        `,
        );
        if (!ok) throw new Error("撤权后仍可调用旧工具");
        return { detail: "授权读取临时文件成功，撤权后旧工具不可用" };
      });
    }

    await runScenario("06-api-source", "兼容 API 来源完整显示", async () => {
      await zoteroEval(port, "addon.openSettings();");
      try {
        await waitFor(
          () =>
            zoteroEval(
              port,
              `
          const label=Services.wm.getMostRecentWindow("gloss:settings")?.document.querySelector(".source-name");
          return label?.textContent==="OpenAI 兼容 API" && label.clientWidth>0 && label.scrollWidth<=label.clientWidth;
        `,
            ),
          { timeoutMs: 10000, intervalMs: 250, label: "API 来源卡片" },
        );
        const screenshot = "06-api-source.png";
        return {
          detail: "来源名称无截断",
          screenshot,
          imageStats: captureWindow({
            captureScript,
            display: xvfb?.display,
            pid: child.pid,
            outPath: path.join(outDir, screenshot),
            titleContains: "Gloss 设置",
          }),
        };
      } finally {
        await zoteroEval(port, 'Services.wm.getMostRecentWindow("gloss:settings")?.close();');
      }
    });

    await runScenario("06-settings-window", "独立设置窗口", async () => {
      await zoteroEval(port, "addon.openSettings();");
      try {
        const settingsInfo = await waitFor(
          () =>
            zoteroEval(
              port,
              `
            const w = Services.wm.getMostRecentWindow("gloss:settings");
            if (!w) return null;
            const app = w.document.getElementById("app");
            if (!app || app.children.length === 0) return null;
            const tab = Array.from(app.querySelectorAll("nav button")).find(el => el.textContent === ${JSON.stringify(groupLabels.annotation)});
            if (!tab) return null;
            if (tab.getAttribute("aria-pressed") !== "true") {
              tab.click();
              return null;
            }
            const preview = app.querySelector(".gl-selection-preview");
            if (!preview?.getBoundingClientRect().width) return null;
            preview.scrollIntoView({block: "center", behavior: "instant"});
            const labels = group => Array.from(preview.querySelectorAll('[data-group="' + group + '"] button'))
              .filter(el => el.getBoundingClientRect().width > 0).map(el => el.textContent.trim());
            const style = w.getComputedStyle(tab);
            const nav = app.querySelector("nav");
            const navLabels = Array.from(app.querySelectorAll("nav button")).map(el => el.textContent.trim());
            const navOverflow = nav ? nav.scrollWidth > nav.clientWidth + 1 : true;
            return {
              color: style.color, background: style.backgroundColor,
              title: w.document.title, sections: app.querySelectorAll("section").length,
              navLabels, navOverflow,
              primary: labels("primary"), more: labels("more"),
            };
          `,
            ),
          { timeoutMs: 15_000, intervalMs: 300, label: "设置页划词操作预览" },
        );
        await sleep(250);
        const file = "06-settings-window.png";
        const stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Gloss 设置",
        });

        const expectedGroups = SETTINGS_GROUPS.map(({ label }) => label);
        if (JSON.stringify(settingsInfo.navLabels) !== JSON.stringify(expectedGroups))
          throw new Error(`设置分组异常：${JSON.stringify(settingsInfo.navLabels)}`);
        if (settingsInfo.navOverflow) throw new Error("设置分组导航出现横向溢出");
        if (settingsInfo.sections !== 12)
          throw new Error(`设置分区数量异常：期望 12，实际 ${settingsInfo.sections}`);
        const { color, background } = settingsInfo;
        if (background === "rgba(0, 0, 0, 0)" || color === background)
          throw new Error(`划词与批注分组激活态不可辨识，文字 ${color}，背景 ${background}`);
        for (const group of ["primary", "more"]) {
          if (JSON.stringify(settingsInfo[group]) !== JSON.stringify(selectionLabels[group]))
            throw new Error(
              `划词按钮不一致（${group}），设置页 ${settingsInfo[group]}，浮条 ${selectionLabels[group]}`,
            );
        }
        const navCheck = await zoteroEval(
          port,
          `
          const w = Services.wm.getMostRecentWindow("gloss:settings");
          const app = w.document.getElementById("app");
          const tick = () => new Promise((r) => w.setTimeout(r, 40));
          const expected = {
            ${JSON.stringify(groupLabels.models)}: ["模型来源", "模型分配"],
            ${JSON.stringify(groupLabels.chat)}: ["对话与回答"],
            ${JSON.stringify(groupLabels.outline)}: ["文章脉络"],
            ${JSON.stringify(groupLabels.annotation)}: ["批注与颜色", "划词操作"],
            ${JSON.stringify(groupLabels.external)}: ["MinerU · PDF 解析增强", "联网增强 MCP", "网络搜索"],
            ${JSON.stringify(groupLabels.local)}: ["工具写入权限", "内置 pi · 本机文件工具", "CLI 工作区"],
          };
          const buttons = Array.from(app.querySelectorAll("nav button"));
          const seen = {};
          for (const btn of buttons) {
            const label = btn.textContent.trim();
            btn.click();
            await tick();
            const headings = Array.from(app.querySelectorAll("section"))
              .filter((el) => !el.hidden)
              .map((el) => el.querySelector("h2")?.textContent?.replace(/（待保存）$/, "").trim());
            seen[label] = headings;
          }
          const search = app.querySelector('nav input[type="search"]');
          const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set;
          setter.call(search, "MinerU");
          search.dispatchEvent(new w.Event("input", { bubbles: true }));
          await tick();
          const filteredHeadings = Array.from(app.querySelectorAll("section"))
            .filter((el) => !el.hidden && !el.classList.contains("filtered"))
            .map((el) => el.querySelector("h2")?.textContent?.trim());
          setter.call(search, "");
          search.dispatchEvent(new w.Event("input", { bubbles: true }));
          await tick();
          return { expected, seen, filteredHeadings };
        `,
        );
        for (const [label, exp] of Object.entries(navCheck.expected)) {
          if (JSON.stringify(navCheck.seen[label]) !== JSON.stringify(exp))
            throw new Error(
              `分组「${label}」标题不匹配：期望 ${JSON.stringify(exp)}，实际 ${JSON.stringify(navCheck.seen[label])}`,
            );
        }
        if (JSON.stringify(navCheck.filteredHeadings) !== JSON.stringify(["MinerU · PDF 解析增强"]))
          throw new Error(`设置搜索过滤 MinerU 异常：${JSON.stringify(navCheck.filteredHeadings)}`);
        await zoteroEval(
          port,
          `
          const w=Services.wm.getMostRecentWindow("gloss:settings");
          const section=w.document.querySelector("#tool-access");
          section.scrollIntoView({block:"start",behavior:"instant"});
          const edit=section.querySelector('input[value="edit"]');
          if(!edit.getBoundingClientRect().width || edit.checked || edit.disabled) throw new Error("写权限默认状态异常");
          edit.click();
          await new Promise(r=>w.setTimeout(r,100));
          if(addon.getSettings().writeTools!=="edit")throw new Error("单独授权未保存");
        `,
        );
        try {
          captureWindow({
            captureScript,
            display: xvfb?.display,
            pid: child.pid,
            outPath: path.join(outDir, "06-tool-access.png"),
            titleContains: "Gloss 设置",
          });
        } finally {
          await zoteroEval(
            port,
            `
            const w=Services.wm.getMostRecentWindow("gloss:settings");
            w.document.querySelector('#tool-access input[value="edit"]').click();
            if(addon.getSettings().writeTools!=="")throw new Error("撤销写权限失败");
          `,
          );
        }
        return {
          detail: `"${settingsInfo.title}" · 6 组切换与搜索通过 · ${settingsInfo.sections} 个设置分区`,
          screenshot: file,
          imageStats: stats,
        };
      } finally {
        await zoteroEval(port, `Services.wm.getMostRecentWindow("gloss:settings")?.close();`);
      }
    });

    for (const [mode, title] of [
      ["invalid", "联网增强拒绝不安全地址"],
      ["enabled", "联网增强启用与认证脱敏"],
      ["removed", "联网增强停用、清除认证与移除"],
    ]) {
      const id = `06-mcp-${mode}`;
      await runScenario(id, title, async () => {
        await zoteroEval(port, "addon.openSettings();");
        try {
          await waitFor(
            () =>
              zoteroEval(
                port,
                `
              const w = Services.wm.getMostRecentWindow("gloss:settings");
              const section = w?.document.querySelector("#web-mcp");
              if (!section) return false;
              if (section.hidden) {
                Array.from(w.document.querySelectorAll("nav button")).find(el => el.textContent === ${JSON.stringify(groupLabels.external)}).click();
                return false;
              }
              return !!section.getBoundingClientRect().width;
            `,
              ),
            { label: title },
          );
          await zoteroEval(
            port,
            `
            const w = Services.wm.getMostRecentWindow("gloss:settings");
            const section = w.document.querySelector("#web-mcp");
            const [toggle, url, header, password] = section.querySelectorAll("input");
            const tick = () => new Promise(resolve => w.requestAnimationFrame(resolve));
            const input = async (el, value) => {
              el.value = value;
              el.dispatchEvent(new w.Event("input", { bubbles: true }));
              await tick();
            };
            const save = async () => {
              await tick();
              w.document.querySelector("footer button").click();
              await tick();
              return addon.getWebMcpDraft();
            };
            const mode = "${mode}";
            if (mode === "removed") {
              if (!toggle.checked || password.value || header.value !== "Authorization") throw Error("重开后配置异常");
              toggle.click();
              if ((await save()).enabled) throw Error("停用失败");
              const [clear, remove] = section.querySelectorAll("button");
              clear.click();
              if ((await save()).headerName) throw Error("清除失败");
              remove.click();
              if ((await save()).url || url.value) throw Error("移除失败");
            } else {
              if (toggle.checked || url.value) throw Error("默认配置异常");
              toggle.click();
              await tick();
              if (mode === "invalid") {
                await input(url, "http://example.org/mcp");
                if ((await save()).url || !w.document.querySelector("footer .err")) throw Error("地址校验失败");
              } else {
                await input(url, "https://example.org/mcp");
                await input(header, "Authorization");
                await input(password, "Bearer smoke");
                const draft = await save();
                if (!draft.enabled || draft.url !== url.value || password.type !== "password" || password.value || draft.headerValue)
                  throw Error("认证或启用状态异常");
              }
            }
            section.scrollIntoView({block:"center",behavior:"instant"});
          `,
          );
          await sleep(250);
          const screenshot = id + ".png";
          const imageStats = captureWindow({
            captureScript,
            display: xvfb?.display,
            pid: child.pid,
            outPath: path.join(outDir, screenshot),
            titleContains: "Gloss 设置",
          });
          return { detail: title, screenshot, imageStats };
        } finally {
          await zoteroEval(port, `Services.wm.getMostRecentWindow("gloss:settings")?.close();`);
        }
      });
    }
    await runScenario("06-mineru", "MinerU 隐私提示与默认关闭", async () => {
      await zoteroEval(port, "addon.openSettings();");
      try {
        await waitFor(
          () =>
            zoteroEval(
              port,
              `
            const w = Services.wm.getMostRecentWindow("gloss:settings");
            const section = w?.document.querySelector("[data-mineru]");
            if (!section) return false;
            if (!section.getBoundingClientRect().width) {
              Array.from(w.document.querySelectorAll("nav button")).find(el => el.textContent === ${JSON.stringify(groupLabels.external)})?.click();
              return false;
            }
            const checks = section.querySelectorAll('input[type="checkbox"]');
            if (checks.length !== 2 || Array.from(checks).some(el => el.checked)
              || !section.querySelector('input[type="password"]')
              || !section.textContent.includes("上传完整 PDF")
              || !section.textContent.includes("清理解析缓存"))
              throw new Error("MinerU 隐私或默认配置异常");
            if (section.querySelector("[aria-live]")?.textContent !== "0 B") return false;
            section.scrollIntoView({block: "center", behavior: "instant"});
            return true;
          `,
            ),
          { timeoutMs: 15000, intervalMs: 300, label: "MinerU 配置与缓存统计" },
        );
        await sleep(250);
        const file = "06-mineru.png";
        const stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Gloss 设置",
        });
        return { detail: "默认关闭，无上传，缓存为空", screenshot: file, imageStats: stats };
      } finally {
        await zoteroEval(port, `Services.wm.getMostRecentWindow("gloss:settings")?.close();`);
      }
    });

    // 7. 聊天面板「正文 / 批注」双 tab 切换、不存在「结论」tab 及展开/还原
    await runScenario("07-reading-tabs", "正文/批注双 tab 切换与展开/还原", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      await zoteroEval(port, `addon.panel?.show();`);
      const opened = await waitFor(
        () =>
          zoteroEval(
            port,
            `
            const win = Zotero.getMainWindow();
            const doc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
            if (!doc) return null;
            const byText = (sel, txt) => [...doc.querySelectorAll(sel)].find((el) => (el.textContent || "").trim() === txt);
            // 抽屉默认折叠：先打开顶部菜单并点击「正文与批注」
            if (!doc.querySelector(".reading-wrap")) {
              const item = byText('[role="menuitem"], button', "正文与批注");
              if (item) {
                item.click();
                return null;
              }
              const menuBtn = doc.querySelector('button[aria-haspopup="menu"]');
              if (menuBtn) {
                menuBtn.click();
                return null;
              }
              return null;
            }
            const textEl = doc.querySelector(".reading-text");
            const toolbar = doc.querySelector(".reading-toolbar");
            if (!textEl || !toolbar) return null;
            const tabs = [...doc.querySelectorAll('[role="tab"]')].map((el) => (el.textContent || "").trim());
            const hasLegacyConclusionUi = Boolean(
              doc.querySelector(".reading-conclusion-bar, .reading-summary"),
            );
            return { tabs, hasLegacyConclusionUi, textLen: (textEl.textContent || "").length };
          `,
          ),
        { timeoutMs: 15_000, intervalMs: 300, label: "reading drawer text tab loaded" },
      );
      if (
        opened.tabs.length !== 2 ||
        opened.tabs[0] !== "正文" ||
        opened.tabs[1] !== "批注" ||
        opened.hasLegacyConclusionUi
      ) {
        throw new Error(`阅读抽屉 tab 结构异常（应仅含正文/批注）：${JSON.stringify(opened)}`);
      }

      const file = "07-reading-tabs.png";
      let stats;
      try {
        // 切到「批注」tab 并等待加载完成
        const annInfo = await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              if (!doc) return null;
              const annTab = [...doc.querySelectorAll('[role="tab"]')].find((el) => (el.textContent || "").trim() === "批注");
              if (!annTab) return null;
              if (annTab.getAttribute("aria-selected") !== "true") {
                annTab.click();
                return null;
              }
              const search = doc.querySelector("input.reading-search");
              const info = doc.querySelector(".reading-info");
              const infoText = (info?.textContent || "").trim();
              const cards = doc.querySelectorAll(".reading-card").length;
              if (!search || infoText === "正在读取…") return null;
              if (infoText && infoText !== "当前附件暂无批注") {
                throw new Error("批注 tab 加载出错：" + infoText);
              }
              if (!infoText && cards === 0) return null;
              return { selected: true, info: infoText, cards };
            `,
            ),
          { timeoutMs: 12_000, intervalMs: 250, label: "reading annotations tab loaded" },
        );
        if (!annInfo?.selected) {
          throw new Error(`批注 tab 切换异常：${JSON.stringify(annInfo)}`);
        }

        // 切回「正文」并展开，校验展开布局与截图
        const expanded = await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              if (!doc) return null;
              const byText = (sel, txt) => [...doc.querySelectorAll(sel)].find((el) => (el.textContent || "").trim() === txt);
              const textTab = byText('[role="tab"]', "正文");
              if (!textTab) return null;
              if (textTab.getAttribute("aria-selected") !== "true") {
                textTab.click();
                return null;
              }
              const wrap = doc.querySelector(".reading-wrap");
              const toolbar = doc.querySelector(".reading-toolbar");
              const scroll = doc.querySelector(".reading-scroll");
              const textEl = doc.querySelector(".reading-text");
              if (!wrap || !toolbar || !scroll || !textEl) return null;
              if (!wrap.classList.contains("is-expanded")) {
                const expandBtn = byText("button", "展开");
                if (!expandBtn) return null;
                expandBtn.click();
                return null;
              }
              return {
                expanded: true,
                hasCollapse: Boolean(byText("button", "还原")),
                toolbarHeight: Math.round(toolbar.getBoundingClientRect().height),
                scrollHeight: Math.round(scroll.clientHeight),
              };
            `,
            ),
          { timeoutMs: 12_000, intervalMs: 250, label: "reading drawer expanded" },
        );
        if (
          !expanded.expanded ||
          !expanded.hasCollapse ||
          expanded.toolbarHeight < 20 ||
          expanded.scrollHeight < 80
        ) {
          throw new Error(`阅读抽屉展开状态异常：${JSON.stringify(expanded)}`);
        }
        await sleep(400);
        stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Zotero",
        });

        // 还原高度并验证状态恢复
        const restored = await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              if (!doc) return null;
              const wrap = doc.querySelector(".reading-wrap");
              if (!wrap) return null;
              const collapseBtn = [...doc.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "还原");
              if (wrap.classList.contains("is-expanded")) {
                collapseBtn?.click();
                return null;
              }
              const expandBtn = [...doc.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "展开");
              return { restored: Boolean(expandBtn) };
            `,
            ),
          { timeoutMs: 8_000, intervalMs: 250, label: "reading drawer restored" },
        );
        if (!restored?.restored) {
          throw new Error(`阅读抽屉还原失败：${JSON.stringify(restored)}`);
        }

        return {
          detail: `tabs=${opened.tabs.join("/")} · text=${opened.textLen}chars · toolbar=${expanded.toolbarHeight}px · scroll=${expanded.scrollHeight}px · restored=true`,
          screenshot: file,
          imageStats: stats,
        };
      } finally {
        await zoteroEval(
          port,
          `
          const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
          const collapseBtn = doc ? [...doc.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "还原") : null;
          collapseBtn?.click();
          doc?.querySelector("button.reading-close")?.click();
        `,
        ).catch(() => {});
      }
    });

    // 8. 划词/后台新建独立会话不覆盖当前活跃会话指针，并可在会话列表中看到
    await runScenario("08-quick-session", "后台新建会话不覆盖活跃指针", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const markerTitle = "划词追问样例";
      const created = await zoteroEval(
        port,
        `
        const ref = { libraryID: ${JSON.stringify(createdItem.libraryID)}, itemKey: ${JSON.stringify(createdItem.itemKey)} };
        const activeBefore = await addon.sessions.activeSessionId(ref, true);
        const bgMeta = await addon.sessions.create(ref, { activate: false });
        await addon.sessions.rename(bgMeta.id, ${JSON.stringify(markerTitle)});
        const activeAfter = await addon.sessions.activeSessionId(ref, false);
        const list = await addon.sessions.list(ref);
        addon.panel?.show();
        return {
          activeBefore,
          activeAfter,
          bgId: bgMeta.id,
          inList: list.some((s) => s.id === bgMeta.id),
          listCount: list.length,
        };
      `,
      );

      const file = "08-quick-session.png";
      let stats;
      try {
        if (!created?.activeBefore || created.bgId === created.activeBefore) {
          throw new Error(`后台新建会话 ID 异常：${JSON.stringify(created)}`);
        }
        if (created.activeAfter !== created.activeBefore) {
          throw new Error(`activate: false 覆盖了活跃会话指针：${JSON.stringify(created)}`);
        }
        if (!created.inList || created.listCount < 2) {
          throw new Error(`后台会话未出现在会话列表中：${JSON.stringify(created)}`);
        }

        const uiInfo = await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const win = Zotero.getMainWindow();
              const doc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              if (!doc) return null;
              const btn = doc.querySelector('button[aria-label="当前会话"]');
              if (!btn) return null;
              if (btn.getAttribute("aria-expanded") !== "true") {
                btn.click();
                return null;
              }
              const opts = [...doc.querySelectorAll('[role="listbox"] [role="option"]')];
              if (opts.length < 2) return null;
              const target = opts.find((el) => (el.textContent || "").includes(${JSON.stringify(markerTitle)}));
              if (!target) return null;
              const selectedCount = opts.filter((el) => el.getAttribute("aria-selected") === "true").length;
              return {
                optionCount: opts.length,
                targetSelected: target.getAttribute("aria-selected") === "true",
                selectedCount,
              };
            `,
            ),
          {
            timeoutMs: 12_000,
            intervalMs: 300,
            label: "quick session visible in session dropdown",
          },
        );

        if (uiInfo.targetSelected || uiInfo.selectedCount !== 1) {
          throw new Error(`会话列表选中状态异常：${JSON.stringify(uiInfo)}`);
        }

        await sleep(400);
        stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Zotero",
        });
        return {
          detail: `active 保持不变 · 列表共 ${uiInfo.optionCount} 项 · 新会话未抢占选中态`,
          screenshot: file,
          imageStats: stats,
        };
      } finally {
        await zoteroEval(
          port,
          `
          const win = Zotero.getMainWindow();
          const doc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
          const btn = doc?.querySelector('button[aria-label="当前会话"][aria-expanded="true"]');
          btn?.click();
          if (${JSON.stringify(created?.bgId || "")}) {
            await addon.sessions.remove(${JSON.stringify(created?.bgId || "")});
          }
        `,
        ).catch(() => {});
      }
    });

    await runScenario("08a-memory", "会话菜单触发当前会话的记忆沉淀", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const menu = `
        const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
        const button = doc?.querySelector('button[aria-label="会话操作"]');
        const entry = [...(doc?.querySelectorAll('[role="menuitem"]') || [])].find(el => el.textContent.trim() === "沉淀记忆");
      `;
      await waitFor(
        () =>
          zoteroEval(
            port,
            menu +
              `
        if (!entry) {button?.click();return false;}
        return !entry.disabled && entry.getBoundingClientRect().width>0;
      `,
          ),
        { timeoutMs: 10000, intervalMs: 250, label: "memory menu" },
      );
      const file = "08a-memory.png";
      const stats = captureWindow({
        captureScript,
        display: xvfb?.display,
        pid: child.pid,
        outPath: path.join(outDir, file),
        titleContains: "Zotero",
      });
      await zoteroEval(
        port,
        menu +
          `
        const ref={libraryID:${JSON.stringify(createdItem.libraryID)},itemKey:${JSON.stringify(createdItem.itemKey)}};
        const rt=await addon.sessions.open(await addon.sessions.activeSessionId(ref,false));
        const original=rt.distillMemory;
        let calls=0;
        rt.distillMemory=function(){calls++;return original.call(this);};
        try { entry.click(); } finally { delete rt.distillMemory; }
        if(calls!==1)throw new Error("沉淀记忆未触发当前会话或重复调用");
        const read=rt.agent.state.tools.find(t=>t.name==="memory_read");
        const result=await read.execute("smoke",{});
        if(result.content[0].text!=="")throw new Error("样例论文记忆应为空");
        return true;
      `,
      );
      return {
        detail: "当前会话触发一次沉淀，样例论文记忆为空",
        screenshot: file,
        imageStats: stats,
      };
    });

    await runScenario("08-message-undo", "撤销多轮并保留输入草稿", async () => {
      const chat = `
        const ref={libraryID:${JSON.stringify(createdItem.libraryID)},itemKey:${JSON.stringify(createdItem.itemKey)}};
        const rt=await addon.sessions.open(await addon.sessions.activeSessionId(ref,false));
        const doc=Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame").contentDocument;
        const input=doc.querySelector(".composer textarea");
        const action=label=>[...doc.querySelectorAll(".message-actions button")].find(b=>b.textContent===label);
      `;
      await zoteroEval(
        port,
        chat +
          `
        if(rt.snapshot().messages.length || input.value)throw new Error("样例会话应为空");
        rt.agent.state.messages=[
          {role:"user",content:"**样例问题**",timestamp:1},
          {role:"assistant",content:[{type:"text",text:"样例回答"}],timestamp:2},
          {role:"user",content:"追问",timestamp:3}
        ];
        rt.onEvent({type:"turn_end"});
        input.value="已有草稿";
        input.dispatchEvent(new doc.defaultView.Event("input",{bubbles:true}));
        return true;
      `,
      );
      const until = (check, label) =>
        waitFor(() => zoteroEval(port, chat + check), { timeoutMs: 10000, intervalMs: 200, label });
      await until('return doc.querySelectorAll(".message-actions").length===3;', "消息操作栏");
      await zoteroEval(port, chat + 'action("撤销").click();return true;');
      await until('return Boolean(action("确认撤销"));', "撤销确认");
      const shot = readerShot("08-message-undo.png");
      await zoteroEval(port, chat + 'action("确认撤销").click();return true;');
      await until(
        'return !rt.snapshot().messages.length && input.value==="已有草稿\\n\\n**样例问题**";',
        "撤销后保留草稿",
      );
      await zoteroEval(
        port,
        chat +
          'input.value="";input.dispatchEvent(new doc.defaultView.Event("input",{bubbles:true}));return true;',
      );
      return shot;
    });

    await runScenario("08-queue", "流式期间排队与删除消息", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const setup = `
        const ref={libraryID:${JSON.stringify(createdItem.libraryID)},itemKey:${JSON.stringify(createdItem.itemKey)}};
        const rt=await addon.sessions.open(await addon.sessions.activeSessionId(ref,false));
        const doc=Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame").contentDocument;
      `;
      const chat =
        setup +
        `
        const field=doc.querySelector(".composer textarea");
        const w=doc.defaultView;
        const engine=rt.agent;
        const rows=[...doc.querySelectorAll(".queued-message")];
      `;
      const run = (code) => zoteroEval(port, chat + code);
      const until = (code, label) =>
        waitFor(() => run(code), { timeoutMs: 5000, intervalMs: 150, label });
      const submit = async (text, queued, enter = false) => {
        await run(`
          field.value=${JSON.stringify(text)};
          field.dispatchEvent(new w.Event("input",{bubbles:true}));
        `);
        const button = `doc.querySelector('.composer [aria-label="${queued ? "排队发送" : "发送"}"]:enabled')`;
        await until(`return !!${button};`, "发送按钮可用");
        await run(
          enter
            ? 'field.dispatchEvent(new w.KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));'
            : `${button}.click();`,
        );
        await until(
          queued
            ? `return !field.value && rt.snapshot().queued.at(-1)?.text===${JSON.stringify(text)};`
            : 'return !field.value && rt.isStreaming && !!doc.querySelector("[aria-label=停止]");',
          text,
        );
      };
      const sendNow = async (text) => {
        await until(
          `
          const row=rows.find(row=>row.querySelector("span")?.textContent?.startsWith(${JSON.stringify(text)}));
          const action=[...row?.querySelectorAll("button")||[]].find(b=>b.textContent.trim()==="立即发送");
          if(!action)return false;
          action.click();
          return true;
        `,
          "立即发送" + text,
        );
      };
      await run(`
        if(rt.isStreaming || rt.snapshot().queued.length || Object.hasOwn(rt,"agent") || field.value)
          throw new Error("样例会话未空闲");
        // 仅遮蔽当前会话的引擎，发送、调度和 UI 更新都由真实会话驱动。
        const fake={
          state:{...engine.state}, attempts:[], interrupted:[],
          prompt(text){
            if(this.state.isStreaming)throw new Error("并发发送");
            this.attempts.push(text);
            this.state.isStreaming=true;
            return new Promise((resolve,reject)=>{
              this.finish=(abort=false)=>{
                this.state.isStreaming=false;
                if(abort){
                  this.interrupted.push(text);
                  reject(new Error("未接收即中断"));
                }else resolve();
              };
            });
          },
          abort(){this.finish(true);}
        };
        Object.defineProperty(rt,"agent",{configurable:true,value:fake});
      `);
      try {
        const initial = "概述研究方法";
        const retry = "补充说明样本量";
        const priority = "优先解释结论";
        const stats = "说明统计方法";
        const limits = "列举局限";
        await submit(initial, false);
        await submit("请比较两组实验的结果", true, true);
        await submit(retry, true);
        await waitFor(
          () =>
            zoteroEval(
              port,
              setup +
                `
          // DOM 已更新时窗口可能仍显示上一帧，等两行完成布局并跨过绘制帧。
          const visible = () => {
            const rows = [...doc.querySelectorAll(".queued-message")];
            return rows.length === 2 && rows.every(row => {
              const box = row.getBoundingClientRect();
              return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= doc.defaultView.innerHeight;
            }) && !!doc.querySelector('[aria-label="停止"]');
          };
          if (!visible()) return false;
          const frame = () => new Promise(resolve => doc.defaultView.requestAnimationFrame(resolve));
          await frame();
          await frame();
          return visible();
        `,
            ),
          { timeoutMs: 5000, intervalMs: 150, label: "待发消息" },
        );
        const shot = readerShot("08-queue.png");
        await zoteroEval(
          port,
          setup +
            `
          doc.querySelector('[aria-label="删除待发消息"]').click();
          const pending=rt.snapshot().queued;
          if(pending.length!==1 || pending[0].text!==${JSON.stringify(retry)})throw new Error("删除待发消息失败");
        `,
        );
        await submit(stats, true);
        await submit(limits, true);
        await submit(priority, true);
        await run("engine.finish();");
        await until(
          `return rt.isStreaming && engine.attempts[1]===${JSON.stringify(retry)};`,
          "首条待发开始",
        );
        await sendNow(priority);
        await until(
          `
          const pending=rt.snapshot().queued;
          return rt.isStreaming && engine.attempts[2]===${JSON.stringify(priority)}
            && pending.map(m=>m.text).join("|")===${JSON.stringify([retry, stats, limits].join("|"))}
            && pending[0].error?.includes("未接收即中断")
            && rows.length===3 && !!rows[0].querySelector("strong");
        `,
          "中断后恢复未接收项",
        );
        await run("engine.finish();");
        await until(
          'return !rt.isStreaming && !!doc.querySelector("[aria-label=发送]") && rows.length===3;',
          "失败项等待重试",
        );
        await sendNow(retry);
        for (const text of [retry, stats, limits]) {
          await until(
            `return rt.isStreaming && engine.attempts.at(-1)===${JSON.stringify(text)};`,
            text,
          );
          await run("engine.finish();");
        }
        await until(
          `
          return !rt.isStreaming && !rt.snapshot().queued.length && !rows.length && !field.value
            && !doc.querySelector('[aria-label="停止"]') && !!doc.querySelector('[aria-label="发送"]');
        `,
          "队列清空且输入栏空闲",
        );
        await run(`
          if(engine.interrupted.join("|")!==${JSON.stringify(retry)} ||
            engine.attempts.join("|")!==${JSON.stringify([initial, retry, priority, retry, stats, limits].join("|"))})
            throw new Error("发送顺序异常："+engine.attempts.join("|"));
        `);
        return { detail: "排队、删除、中断优先、恢复重试和余项顺序通过，已空闲", ...shot };
      } finally {
        await zoteroEval(
          port,
          setup +
            `
          try {
            for(const item of rt.snapshot().queued)rt.removeQueued(item.id);
            if(rt.isStreaming)rt.agent.finish();
            await Promise.resolve();
          } finally {
            delete rt.agent;
            rt.changes.emit(rt.snapshot());
          }
        `,
        );
      }
    });

    await runScenario("08-api-model", "聊天菜单同步自定义网关模型和思考强度", async () => {
      const before = await zoteroEval(
        port,
        'const {baseUrl,extraModels}=addon.getSettings("draft");return {baseUrl,extraModels};',
      );
      const chat = `
        const doc=Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
        const model=doc?.querySelector('[aria-label="选择模型"]');
        const effort=doc?.querySelector('[aria-label="选择思考强度"]');
      `;
      try {
        await zoteroEval(
          port,
          'addon.saveSettings({baseUrl:"https://gateway.invalid/v1",extraModels:"volcengine/deepseek-v4.1-flash"});',
        );
        await waitFor(
          () =>
            zoteroEval(
              port,
              chat +
                `
          if(model?.querySelector(".dd-value")?.textContent!=="volcengine/deepseek-v4.1-flash")return false;
          if(model.getAttribute("aria-expanded")!=="true"){model.click();return false;}
          return doc.querySelector(".dd-group")?.textContent==="OpenAI 兼容 API" && doc.querySelector(".dd-label")?.textContent==="volcengine/deepseek-v4.1-flash";
        `,
            ),
          { timeoutMs: 10000, intervalMs: 250, label: "自定义模型" },
        );
        const shot = readerShot("08-api-model.png");
        await zoteroEval(port, chat + "model.click();effort.click();");
        await waitFor(
          () =>
            zoteroEval(
              port,
              chat +
                `
          return [...doc.querySelectorAll(".dd-label")].some(el=>el.textContent==="思考：high");
        `,
            ),
          { timeoutMs: 10000, intervalMs: 250, label: "原始思考强度" },
        );
        readerShot("08-api-effort.png");
        return { ...shot, detail: "聊天菜单已显示网关模型和原始档位" };
      } finally {
        await zoteroEval(
          port,
          chat +
            `
          if(effort?.getAttribute("aria-expanded")==="true")effort.click();
          addon.saveSettings(${JSON.stringify(before)});
        `,
        );
      }
    });

    await runScenario("08-message-copy", "复制工具调用过程中的 Markdown 原文", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const setup = `
        const ref={libraryID:${JSON.stringify(createdItem.libraryID)},itemKey:${JSON.stringify(createdItem.itemKey)}};
        const rt=await addon.sessions.open(await addon.sessions.activeSessionId(ref,false));
        const doc=Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame").contentDocument;
        const nav=doc.defaultView.navigator;
        const button=doc.querySelector(".proc-text .message-actions button");
      `;
      await zoteroEval(
        port,
        setup +
          `
        if(rt.snapshot().messages.length || Object.hasOwn(nav,"clipboard")) throw new Error("样例环境未清空");
        Object.defineProperty(nav,"clipboard",{configurable:true,value:{async writeText(text){this.copied=text;}}});
        const messages=[{role:"assistant",timestamp:1,content:[
          {type:"text",text:"**检索**"},
          {type:"toolCall",id:"search",name:"search",arguments:{}},
          {type:"text",text:"完成"}
        ]}];
        rt.changes.emit({...rt.snapshot(),messages,version:-2});
        return true;
      `,
      );
      try {
        await waitFor(
          () =>
            zoteroEval(
              port,
              setup +
                `
          if(!button)return false;
          button.click();
          return true;
        `,
            ),
          { timeoutMs: 10000, intervalMs: 200, label: "过程复制按钮" },
        );
        await waitFor(
          () =>
            zoteroEval(
              port,
              setup +
                `
          return button?.textContent==="已复制" && nav.clipboard.copied==="**检索**完成";
        `,
            ),
          { timeoutMs: 3000, intervalMs: 100, label: "复制完整 Markdown" },
        );
        return readerShot("08-message-copy.png");
      } finally {
        await zoteroEval(
          port,
          setup +
            `
          delete nav.clipboard;
          rt.changes.emit(rt.snapshot());
          return true;
        `,
        );
      }
    });

    await runScenario("08b-memory-cli", "不支持自动沉淀的 CLI 显示限制", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const session = `
        const ref={libraryID:${JSON.stringify(createdItem.libraryID)},itemKey:${JSON.stringify(createdItem.itemKey)}};
        const rt=await addon.sessions.open(await addon.sessions.activeSessionId(ref,false));
        const doc=Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
        const button=doc?.querySelector('button[aria-label="会话操作"]');
      `;
      const original = await zoteroEval(port, session + "return rt.snapshot().modelId;");
      try {
        for (const model of ["codex", "agy"]) {
          await zoteroEval(port, session + `rt.setModel(${JSON.stringify(model)});return true;`);
          await waitFor(
            () =>
              zoteroEval(
                port,
                session +
                  `
            const target = ${JSON.stringify(model)};
            const selected = doc?.querySelector('[aria-label="选择模型"] .dd-value')?.textContent.trim();
            if (rt.snapshot().modelId !== target || selected !== target) return false;
            if(button?.getAttribute("aria-expanded")!=="true"){button?.click();return false;}
            const entry=[...doc.querySelectorAll('[role="menuitem"]')].find(el=>el.textContent.trim()==="仅支持手动读写记忆无法自动注入或沉淀");
            return !!entry?.disabled && entry.getBoundingClientRect().width>0 && entry.scrollWidth<=entry.clientWidth;
          `,
              ),
            { timeoutMs: 10000, intervalMs: 250, label: model + " memory menu" },
          );
        }
        const file = "08b-memory-cli.png";
        const stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Zotero",
        });
        return {
          detail: "Codex 和 Antigravity 均禁用沉淀并提示仅支持手动读写",
          screenshot: file,
          imageStats: stats,
        };
      } finally {
        await zoteroEval(
          port,
          session +
            `
          if(button?.getAttribute("aria-expanded")==="true")button.click();
          rt.setModel(${JSON.stringify(original)});
          return true;
        `,
        );
      }
    });

    // 9. 暗色主题切换（系统 prefers-color-scheme + data-dark）并验收阅读器、脉络面板与聊天侧栏
    await runScenario("09-theme-dark", "暗色主题切换与对比度", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const prevTheme = await zoteroEval(
        port,
        `
        const win = Zotero.getMainWindow();
        const reader = Zotero.Reader.getByTabID?.(win.Zotero_Tabs.selectedID) || Zotero.Reader._readers?.[0];
        const readerDoc = reader?._iframeWindow?.document;
        const chatDoc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
        const prefKey = "ui.systemUsesDarkTheme";
        const hasPref = Services.prefs.prefHasUserValue(prefKey);
        const prefVal = hasPref ? Services.prefs.getIntPref(prefKey) : null;
        return {
          hasPref,
          prefVal,
          winDark: win.document.documentElement.hasAttribute("data-dark"),
          readerDark: Boolean(readerDoc?.documentElement?.hasAttribute("data-dark")),
          readerScheme: readerDoc?.documentElement?.getAttribute("data-color-scheme") ?? null,
          chatDark: Boolean(chatDoc?.documentElement?.hasAttribute("data-dark")),
        };
      `,
      );

      const file = "09-theme-dark.png";
      try {
        await zoteroEval(
          port,
          `
          addon.panel?.show();
          const win = Zotero.getMainWindow();
          const reader = Zotero.Reader.getByTabID?.(win.Zotero_Tabs.selectedID) || Zotero.Reader._readers?.[0];
          const readerDoc = reader?._iframeWindow?.document;
          const chatDoc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
          // 确保脉络侧栏处于展开态，单张截图同时覆盖阅读器、脉络面板与聊天侧栏
          if (readerDoc) {
            const container = readerDoc.querySelector("#sidebarContainer");
            const outlineBtn = readerDoc.querySelector("#viewGlossOutline") || readerDoc.querySelector('.gloss-toolbar button[title="文章脉络"]');
            if (!container || container.getAttribute("data-gloss-active") !== "true") {
              outlineBtn?.click();
            }
            readerDoc.documentElement.setAttribute("data-dark", "");
            readerDoc.documentElement.setAttribute("data-color-scheme", "dark");
          }
          Services.prefs.setIntPref("ui.systemUsesDarkTheme", 1);
          win.document.documentElement.setAttribute("data-dark", "");
          chatDoc?.documentElement?.setAttribute("data-dark", "");
        `,
        );

        const themeInfo = await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const parseRgb = (str) => {
                const m = String(str || "").match(/rgba?\\((\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?)/);
                return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
              };
              const luminance = ([r, g, b]) => {
                const chan = (v) => {
                  const s = v / 255;
                  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                };
                return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
              };
              const contrast = (c1, c2) => {
                const l1 = luminance(c1);
                const l2 = luminance(c2);
                return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
              };
              const win = Zotero.getMainWindow();
              const chatDoc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              if (!chatDoc) return null;
              const chatStyle = chatDoc.defaultView.getComputedStyle(chatDoc.body);
              const bgRgb = parseRgb(chatStyle.backgroundColor);
              const fgRgb = parseRgb(chatStyle.color);
              if (!bgRgb || !fgRgb) return null;
              const bgLum = luminance(bgRgb);
              if (bgLum >= 0.25) return null;
              const ratio = Math.round(contrast(bgRgb, fgRgb) * 100) / 100;
              const reader = Zotero.Reader.getByTabID?.(win.Zotero_Tabs.selectedID) || Zotero.Reader._readers?.[0];
              const readerDoc = reader?._iframeWindow?.document;
              const gutter = readerDoc?.querySelector("#glossOutlineView .glo-gutter");
              const gutterStyle = gutter ? readerDoc.defaultView.getComputedStyle(gutter) : null;
              return {
                chatBg: chatStyle.backgroundColor,
                chatFg: chatStyle.color,
                bgLum: Math.round(bgLum * 1000) / 1000,
                contrast: ratio,
                darkMedia: chatDoc.defaultView.matchMedia("(prefers-color-scheme: dark)").matches,
                gutterBg: gutterStyle?.backgroundColor || "",
                gutterFg: gutterStyle?.color || "",
              };
            `,
            ),
          { timeoutMs: 10_000, intervalMs: 300, label: "dark theme styles applied" },
        );

        if (themeInfo.contrast < 4.5) {
          throw new Error(
            `暗色主题聊天侧栏对比度不足（${themeInfo.contrast} < 4.5）：${JSON.stringify(themeInfo)}`,
          );
        }

        await untilReader(
          'if (toggle.dataset.on !== "true") toggle.click(); return toggle.dataset.on === "true";',
          "暗色重点开启",
        );
        await sleep(500);
        const stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Zotero",
        });
        await inReader("toggle.click();");
        await sleep(300);
        readerShot("09-theme-dark-marks-off.png");
        const composer = `
          const doc=Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame").contentDocument;
          const ta=doc.querySelector(".composer textarea");
          const W=doc.defaultView;
          const input=value=>{ta.value=value;ta.dispatchEvent(new W.Event("input",{bubbles:true}));};
        `;
        await zoteroEval(
          port,
          composer +
            `
          const original=addon.sessions.predict;
          const box=ta.closest(".composer");
          const width=box.style.maxWidth;
          addon.sessions.predict=()=>({result:Promise.resolve("实验结果如何验证？"),abort(){}});
          try {
            box.style.maxWidth="290px";
            ta.focus();
            ta.dispatchEvent(new W.CompositionEvent("compositionstart",{bubbles:true}));
            input("shi");
            await Zotero.Promise.delay(750);
            if(doc.querySelector(".prediction")) throw Error("组合输入触发预测");
            ta.dispatchEvent(new W.CompositionEvent("compositionend",{bubbles:true}));
            input("本文的");
            await Zotero.Promise.delay(900);
            if(!doc.querySelector(".prediction")?.textContent.includes("实验结果")) throw Error("缺少输入补全");
          } finally {
            addon.sessions.predict=original;
            box.dataset.originalWidth=width;
          }
        `,
        );
        readerShot("09-theme-dark-prediction.png");
        await zoteroEval(
          port,
          composer +
            `
          const box=ta.closest(".composer");
          box.style.maxWidth=box.dataset.originalWidth;
          delete box.dataset.originalWidth;
          ta.dispatchEvent(new W.KeyboardEvent("keydown",{key:"Tab",bubbles:true,cancelable:true}));
          await Zotero.Promise.delay(100);
          const accepted=ta.value;
          input("");
          if(accepted!=="本文的实验结果如何验证？") throw Error("Tab 采纳失败");
        `,
        );
        await inReader("toggle.click();");
        return {
          detail: `chat bg=${themeInfo.chatBg} fg=${themeInfo.chatFg} · 对比度=${themeInfo.contrast}:1 · media=${themeInfo.darkMedia} · gutter=${themeInfo.gutterBg || "inherit"}`,
          screenshot: file,
          imageStats: stats,
        };
      } finally {
        await zoteroEval(
          port,
          `
          const prefKey = "ui.systemUsesDarkTheme";
          if (${JSON.stringify(prevTheme?.hasPref)}) {
            Services.prefs.setIntPref(prefKey, ${JSON.stringify(prevTheme?.prefVal ?? 0)});
          } else {
            Services.prefs.clearUserPref(prefKey);
          }
          const win = Zotero.getMainWindow();
          if (!${JSON.stringify(prevTheme?.winDark)}) win.document.documentElement.removeAttribute("data-dark");
          const chatDoc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
          if (chatDoc && !${JSON.stringify(prevTheme?.chatDark)}) chatDoc.documentElement.removeAttribute("data-dark");
          const reader = Zotero.Reader.getByTabID?.(win.Zotero_Tabs.selectedID) || Zotero.Reader._readers?.[0];
          const readerDoc = reader?._iframeWindow?.document;
          if (readerDoc) {
            if (!${JSON.stringify(prevTheme?.readerDark)}) readerDoc.documentElement.removeAttribute("data-dark");
            const prevScheme = ${JSON.stringify(prevTheme?.readerScheme)};
            if (prevScheme === null) readerDoc.documentElement.removeAttribute("data-color-scheme");
            else readerDoc.documentElement.setAttribute("data-color-scheme", prevScheme);
          }
        `,
        ).catch(() => {});
      }
    });

    // 10. 图表放大查看器（diagram.html）：CSS transform 缩放/平移与 Escape 关闭清理
    await runScenario("10-diagram-viewer", "图表放大查看器缩放与平移", async () => {
      const sampleCode = [
        "flowchart LR",
        '  A["PDF 阅读器"] --> B["Gloss 脉络"]',
        '  B --> C["对话侧栏"]',
      ].join("\n");
      const sampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="220" viewBox="0 0 560 220">
        <rect width="560" height="220" rx="12" fill="#f8fafc" stroke="#cbd5e1" stroke-width="2"/>
        <rect x="28" y="70" width="140" height="72" rx="10" fill="#dbeafe" stroke="#2563eb" stroke-width="2"/>
        <text x="98" y="112" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#1e3a8a">PDF Reader</text>
        <line x1="168" y1="106" x2="208" y2="106" stroke="#334155" stroke-width="2.5"/>
        <polygon points="208,100 220,106 208,112" fill="#334155"/>
        <rect x="220" y="70" width="136" height="72" rx="10" fill="#dcfce7" stroke="#16a34a" stroke-width="2"/>
        <text x="288" y="112" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#14532d">Gloss Outline</text>
        <line x1="356" y1="106" x2="396" y2="106" stroke="#334155" stroke-width="2.5"/>
        <polygon points="396,100 408,106 396,112" fill="#334155"/>
        <rect x="408" y="70" width="124" height="72" rx="10" fill="#fef3c7" stroke="#d97706" stroke-width="2"/>
        <text x="470" y="112" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#78350f">Chat Panel</text>
      </svg>`;
      const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sampleSvg)}`;

      const file = "10-diagram-viewer.png";
      try {
        await zoteroEval(
          port,
          `
          const win = Zotero.getMainWindow();
          win.openDialog(
            "chrome://gloss/content/diagram.html",
            "",
            "chrome,resizable,centerscreen,dialog=no,width=900,height=620",
            { src: ${JSON.stringify(svgUrl)}, code: ${JSON.stringify(sampleCode)} },
          );
        `,
        );

        const initInfo = await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const w = Services.wm.getMostRecentWindow("gloss:diagram");
              if (!w) return null;
              const img = w.document.getElementById("img");
              if (!img || !img.naturalWidth || !img.style.transform) return null;
              return {
                transform: img.style.transform,
                zoom: w.document.getElementById("zoom")?.textContent || "",
              };
            `,
            ),
          { timeoutMs: 12_000, intervalMs: 250, label: "gloss:diagram viewer loaded" },
        );

        const gesture = await zoteroEval(
          port,
          `
          const parseTransform = (t) => {
            const m = String(t || "").match(/translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)\\s*scale\\(([-\\d.]+)\\)/);
            if (!m) return null;
            return { tx: Number(m[1]), ty: Number(m[2]), scale: Number(m[3]) };
          };
          const w = Services.wm.getMostRecentWindow("gloss:diagram");
          if (!w) throw new Error("gloss:diagram 窗口丢失");
          const img = w.document.getElementById("img");
          const stage = w.document.getElementById("stage");
          const plus = w.document.getElementById("plus");
          const before = parseTransform(img.style.transform);
          if (!before) throw new Error("初始 transform 无法解析：" + img.style.transform);

          plus.click();
          plus.click();
          const afterZoom = parseTransform(img.style.transform);
          const zoomText = w.document.getElementById("zoom")?.textContent || "";

          const rect = stage.getBoundingClientRect();
          const sx = rect.left + rect.width / 2;
          const sy = rect.top + rect.height / 2;
          const dx = 120;
          const dy = 70;
          const emitPtr = (type, x, y) => {
            const ev = new w.PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 1,
              pointerType: "mouse",
              isPrimary: true,
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              clientX: x,
              clientY: y,
            });
            stage.dispatchEvent(ev);
          };
          emitPtr("pointerdown", sx, sy);
          emitPtr("pointermove", sx + dx, sy + dy);
          emitPtr("pointerup", sx + dx, sy + dy);
          const afterPan = parseTransform(img.style.transform);
          const panTransform = img.style.transform;
          return { before, afterZoom, afterPan, zoomText, panTransform, dx, dy };
        `,
        );

        if (!gesture.afterZoom || gesture.afterZoom.scale <= gesture.before.scale) {
          throw new Error(`缩放未生效：${JSON.stringify(gesture)}`);
        }
        const txDelta = gesture.afterPan.tx - gesture.afterZoom.tx;
        const tyDelta = gesture.afterPan.ty - gesture.afterZoom.ty;
        if (Math.abs(txDelta - gesture.dx) > 2 || Math.abs(tyDelta - gesture.dy) > 2) {
          throw new Error(
            `平移位移异常：delta=(${txDelta}, ${tyDelta})，期望=(${gesture.dx}, ${gesture.dy})`,
          );
        }

        await sleep(500);
        const stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Gloss · 图表",
        });

        await zoteroEval(
          port,
          `
          const w = Services.wm.getMostRecentWindow("gloss:diagram");
          w?.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        `,
        );
        const closed = await waitFor(
          () => zoteroEval(port, 'return !Services.wm.getMostRecentWindow("gloss:diagram");'),
          { timeoutMs: 5_000, intervalMs: 150, label: "gloss:diagram closed by Escape" },
        );
        if (!closed) throw new Error("Escape 未能关闭图表查看器");

        return {
          detail: `init=${initInfo.zoom} → zoom=${gesture.zoomText} · pan=(${Math.round(txDelta)}, ${Math.round(tyDelta)})px · Escape 关闭通过`,
          screenshot: file,
          imageStats: stats,
        };
      } finally {
        await zoteroEval(port, 'Services.wm.getMostRecentWindow("gloss:diagram")?.close();').catch(
          () => {},
        );
      }
    });

    // 11. 批注软删除与回收站恢复（零 LLM 调用，覆盖 ADR-0005 / #176 软删除链路）
    await runScenario("11-annotation-trash", "批注软删除与回收站恢复", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const smokeText = "Gloss Smoke Trash Test";
      const smokeComment = "trash recovery smoke";
      const file = "11-annotation-trash.png";
      let createdAnn = null;
      try {
        // 确保仍选中样例 PDF 阅读器标签页，使 addon.reading.* 解析到同一附件
        await zoteroEval(
          port,
          `
          const mainWin = Zotero.getMainWindow();
          if (${JSON.stringify(createdItem.tabID || "")} && mainWin?.Zotero_Tabs?.select) {
            mainWin.Zotero_Tabs.select(${JSON.stringify(createdItem.tabID || "")});
          }
          addon.context.refresh();
          return true;
        `,
        );

        await waitFor(
          () =>
            zoteroEval(
              port,
              `
              addon.context.refresh();
              return addon.context.get()?.attachmentID === ${JSON.stringify(createdItem.attachmentID)};
            `,
            ),
          { timeoutMs: 8_000, intervalMs: 200, label: "sample PDF context active" },
        );

        createdAnn = await zoteroEval(
          port,
          `
          const ann = new Zotero.Item("annotation");
          ann.libraryID = ${JSON.stringify(createdItem.libraryID)};
          ann.parentID = ${JSON.stringify(createdItem.attachmentID)};
          ann.annotationType = "highlight";
          ann.annotationColor = "#ffd400";
          ann.annotationPageLabel = "1";
          ann.annotationSortIndex = "00000|000000|00000";
          ann.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[72, 700, 220, 720]] });
          ann.annotationText = ${JSON.stringify(smokeText)};
          ann.annotationComment = ${JSON.stringify(smokeComment)};
          const annID = await ann.saveTx();
          if (!annID || !ann.key) throw new Error("临时批注创建失败");
          return { annID, key: ann.key };
        `,
        );

        const initialList = await zoteroEval(
          port,
          `
          const list = await addon.reading.annotations();
          return {
            found: list.some((a) => a.key === ${JSON.stringify(createdAnn.key)}),
            count: list.length,
          };
        `,
        );
        if (!initialList?.found) {
          throw new Error(
            `新建批注未出现在 addon.reading.annotations()：${JSON.stringify(createdAnn)}`,
          );
        }

        const trashCheck = await zoteroEval(
          port,
          `
          const win = Zotero.getMainWindow();
          if (!win) throw new Error("主窗口不可用");
          const confirmDesc = Object.getOwnPropertyDescriptor(win, "confirm");
          let removed;
          win.confirm = () => true;
          try {
            removed = await addon.reading.remove([${JSON.stringify(createdAnn.key)}]);
          } finally {
            if (confirmDesc) Object.defineProperty(win, "confirm", confirmDesc);
            else delete win.confirm;
          }
          const trashedItem = Zotero.Items.get(${JSON.stringify(createdAnn.annID)});
          const listAfter = await addon.reading.annotations();
          return {
            removed,
            deleted: trashedItem?.deleted === true,
            stillVisible: listAfter.some((a) => a.key === ${JSON.stringify(createdAnn.key)}),
          };
        `,
        );
        if (!trashCheck?.removed || !trashCheck.deleted || trashCheck.stillVisible) {
          throw new Error(`批注软删除校验失败：${JSON.stringify(trashCheck)}`);
        }

        // Zotero.Items 无 untrash 方法（见 zotero-types items.d.ts），通过 deleted = false + saveTx 恢复
        const restoreCheck = await zoteroEval(
          port,
          `
          const item = Zotero.Items.get(${JSON.stringify(createdAnn.annID)});
          if (!item) throw new Error("软删除后找不到批注记录：" + ${JSON.stringify(createdAnn.annID)});
          item.deleted = false;
          await item.saveTx();
          const refreshed = Zotero.Items.get(${JSON.stringify(createdAnn.annID)});
          const listAfter = await addon.reading.annotations();
          return {
            deleted: refreshed?.deleted === true,
            restoredVisible: listAfter.some((a) => a.key === ${JSON.stringify(createdAnn.key)}),
            count: listAfter.length,
          };
        `,
        );
        if (restoreCheck?.deleted || !restoreCheck?.restoredVisible) {
          throw new Error(`批注回收站恢复校验失败：${JSON.stringify(restoreCheck)}`);
        }

        await zoteroEval(
          port,
          `
          await addon.openAnnotation(${JSON.stringify(createdItem.libraryID)}, ${JSON.stringify(createdAnn.key)});
          addon.panel?.show();
          return true;
        `,
        );

        await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              if (!doc) return null;
              const byText = (sel, txt) => [...doc.querySelectorAll(sel)].find((el) => (el.textContent || "").trim() === txt);
              if (!doc.querySelector(".reading-wrap")) {
                const item = byText('[role="menuitem"], button', "正文与批注");
                if (item) {
                  item.click();
                  return null;
                }
                const menuBtn = doc.querySelector('button[aria-haspopup="menu"]');
                menuBtn?.click();
                return null;
              }
              const annTab = byText('[role="tab"]', "批注");
              if (!annTab) return null;
              if (annTab.getAttribute("aria-selected") !== "true") {
                annTab.click();
                return null;
              }
              const cards = [...doc.querySelectorAll(".reading-card")];
              const hit = cards.find((el) => (el.textContent || "").includes(${JSON.stringify(smokeText)}));
              return hit ? { count: cards.length } : null;
            `,
            ),
          { timeoutMs: 12_000, intervalMs: 250, label: "restored annotation card visible" },
        );

        await sleep(500);
        const stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: "Zotero",
        });

        return {
          detail: `key=${createdAnn.key} · 创建→软删除(deleted=true)→恢复(deleted=false)→批注卡片可见`,
          screenshot: file,
          imageStats: stats,
        };
      } finally {
        await zoteroEval(
          port,
          `
          const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
          doc?.querySelector("button.reading-close")?.click();
          addon.panel?.hide();
          const annID = ${JSON.stringify(createdAnn?.annID ?? null)};
          if (annID) {
            await Zotero.Items.trashTx([annID]);
          }
        `,
        ).catch(() => {});
      }
    });

    // 11b. 独立会话管理标签页（复用、筛选、行内/批量确认、暗色与窄屏响应式）
    await runScenario("11b-sessions-tab", "独立会话管理标签页与批量操作", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const files = {
        light: "11b-sessions-tab-light.png",
        confirm: "11b-sessions-tab-confirm.png",
        dark: "11b-sessions-tab-dark.png",
        narrow: "11b-sessions-tab-narrow.png",
      };
      const seededIds = [];
      let secondItemID = null;
      let prevTheme = null;
      let prevSize = null;
      let openedTabID = null;
      try {
        prevTheme = await zoteroEval(
          port,
          `
          const prefKey = "ui.systemUsesDarkTheme";
          const hasPref = Services.prefs.prefHasUserValue(prefKey);
          return {
            hasPref,
            prefVal: hasPref ? Services.prefs.getIntPref(prefKey) : null,
            winDark: Zotero.getMainWindow().document.documentElement.hasAttribute("data-dark"),
          };
        `,
        );
        prevSize = await zoteroEval(
          port,
          `const w = Zotero.getMainWindow(); return { w: w.outerWidth, h: w.outerHeight };`,
        );

        const seeded = await zoteroEval(
          port,
          `
          const mainWin = Zotero.getMainWindow();
          if (${JSON.stringify(createdItem.tabID || "")} && mainWin?.Zotero_Tabs?.select) {
            mainWin.Zotero_Tabs.select(${JSON.stringify(createdItem.tabID || "")});
          }
          addon.context.refresh();
          const item2 = new Zotero.Item("journalArticle");
          item2.libraryID = ${JSON.stringify(createdItem.libraryID)};
          item2.setField("title", "Gloss Smoke Second Paper on Structured Reading");
          const item2ID = await item2.saveTx();
          const ref1 = { libraryID: ${JSON.stringify(createdItem.libraryID)}, itemKey: ${JSON.stringify(createdItem.itemKey)} };
          const ref2 = { libraryID: item2.libraryID, itemKey: item2.key };
          const s1 = await addon.sessions.create(ref1, { activate: false });
          const s2 = await addon.sessions.create(ref1, { activate: false });
          const s3 = await addon.sessions.create(ref2, { activate: false });
          await addon.sessions.rename(s1.id, "主论文核心方法讨论与实验复核");
          await addon.sessions.rename(s2.id, "待提问空会话");
          await addon.sessions.rename(s3.id, "Cross-paper long title for responsive layout verification");
          const wasLocked = Boolean(Zotero.locked);
          const db = new Zotero.DBConnection("gloss");
          try {
            await db.queryAsync("UPDATE sessions SET messageCount = 6, model = ?, updated = ? WHERE id = ?", ["deepseek-chat", Date.now(), s1.id]);
            await db.queryAsync("UPDATE sessions SET messageCount = 0, model = ?, updated = ? WHERE id = ?", ["", Date.now() - 60000, s2.id]);
            await db.queryAsync("UPDATE sessions SET messageCount = 12, model = ?, updated = ? WHERE id = ?", ["claude-sonnet-4", Date.now() - 120000, s3.id]);
          } finally {
            await db.closeDatabase(true);
            // 并发打开 gloss.sqlite 会弹出完整性检查遮罩且不自动消失。
            if (!wasLocked) Zotero.hideZoteroPaneOverlays?.();
          }
          addon.openSessions();
          const tabsAfter1 = (mainWin.Zotero_Tabs._tabs || []).filter((t) => t.type === "gloss-sessions").map((t) => t.id);
          addon.openSessions();
          const tabsAfter2 = (mainWin.Zotero_Tabs._tabs || []).filter((t) => t.type === "gloss-sessions").map((t) => t.id);
          return { item2ID, ids: [s1.id, s2.id, s3.id], tabsAfter1, tabsAfter2, selectedType: mainWin.Zotero_Tabs.selectedType };
        `,
        );
        secondItemID = seeded.item2ID;
        seededIds.push(...seeded.ids);
        openedTabID = seeded.tabsAfter2[0] ?? null;
        if (
          seeded.tabsAfter1.length !== 1 ||
          seeded.tabsAfter2.length !== 1 ||
          seeded.tabsAfter1[0] !== seeded.tabsAfter2[0]
        ) {
          throw new Error(`会话管理标签页未复用：${JSON.stringify(seeded)}`);
        }

        const frameExpr = `
          const win = Zotero.getMainWindow();
          const tab = (win.Zotero_Tabs._tabs || []).find((t) => t.type === "gloss-sessions");
          const frame = tab && win.document.getElementById(tab.id)?.querySelector("iframe");
          const doc = frame?.contentDocument;
        `;

        await waitFor(
          () =>
            zoteroEval(
              port,
              `${frameExpr}
              if (!doc) return false;
              return doc.querySelectorAll(".line:not(.head)").length >= 3;`,
            ),
          { timeoutMs: 12_000, intervalMs: 250, label: "sessions tab rows rendered" },
        );
        await sleep(400);
        const lightStats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, files.light),
          titleContains: "Zotero",
        });

        // 校验快捷筛选（当前文献 / 空会话）与单选无重复导出按钮
        const filterCheck = await zoteroEval(
          port,
          `${frameExpr}
          const tick = () => new Promise((r) => setTimeout(r, 30));
          const clickChip = (label) => [...doc.querySelectorAll(".tools .gl-chip")].find((c) => c.textContent?.trim() === label)?.click();
          clickChip("当前文献");
          await tick();
          const currentCount = doc.querySelectorAll(".line:not(.head)").length;
          clickChip("空会话");
          await tick();
          const emptyCount = doc.querySelectorAll(".line:not(.head)").length;
          clickChip("全部");
          await tick();
          const allChecks = () => [...doc.querySelectorAll(".line:not(.head) input[type=checkbox]")];
          allChecks()[0]?.click();
          await tick();
          const singleBatchLabels = [...doc.querySelectorAll(".batch button")].map((b) => b.textContent?.trim());
          allChecks()[2]?.click();
          await tick();
          const multiBatchLabels = [...doc.querySelectorAll(".batch button")].map((b) => b.textContent?.trim());
          const deleteBtn = [...doc.querySelectorAll(".line:not(.head)")][1]?.querySelector(".actions button:last-child");
          deleteBtn?.click();
          await tick();
          const armedText = [...doc.querySelectorAll(".line:not(.head)")][1]?.querySelector(".actions button")?.textContent?.trim();
          return { currentCount, emptyCount, singleBatchLabels, multiBatchLabels, armedText };`,
        );
        if (
          filterCheck.currentCount < 2 ||
          filterCheck.emptyCount < 1 ||
          filterCheck.singleBatchLabels.includes("合并导出") ||
          !filterCheck.multiBatchLabels.includes("合并导出") ||
          !filterCheck.multiBatchLabels.includes("逐条导出") ||
          filterCheck.armedText !== "确认？"
        ) {
          throw new Error(`筛选或确认态校验失败：${JSON.stringify(filterCheck)}`);
        }
        await sleep(300);
        captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, files.confirm),
          titleContains: "Zotero",
        });

        // 暗色主题
        await zoteroEval(
          port,
          `${frameExpr}
          Services.prefs.setIntPref("ui.systemUsesDarkTheme", 1);
          win.document.documentElement.setAttribute("data-dark", "");
          doc?.documentElement?.setAttribute("data-dark", "");
          return true;`,
        );
        await sleep(400);
        captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, files.dark),
          titleContains: "Zotero",
        });

        // 窄屏响应式（强制 iframe 宽 640px，绕过 Zotero 主窗口最小宽度以真实触发 @media width < 820px）
        await zoteroEval(
          port,
          `
          Services.prefs.setIntPref("ui.systemUsesDarkTheme", 0);
          ${frameExpr}
          win.document.documentElement.removeAttribute("data-dark");
          if (frame) {
            frame.style.flex = "none";
            frame.style.width = "640px";
          }
          doc?.documentElement?.removeAttribute("data-dark");
          return true;`,
        );
        await sleep(500);
        const overflow = await zoteroEval(
          port,
          `${frameExpr}
          const de = doc?.documentElement;
          return { scrollW: de?.scrollWidth ?? 0, clientW: de?.clientWidth ?? 0 };`,
        );
        if (overflow.clientW >= 880 || overflow.scrollW > overflow.clientW + 2) {
          throw new Error(`窄屏断点未命中或出现横向溢出：${JSON.stringify(overflow)}`);
        }
        captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, files.narrow),
          titleContains: "Zotero",
        });
        await zoteroEval(
          port,
          `${frameExpr}
          if (frame) {
            frame.style.flex = "1";
            frame.style.width = "100%";
          }
          return true;`,
        );

        // 确认行内删除确实删除空会话并刷新列表
        const delCheck = await zoteroEval(
          port,
          `${frameExpr}
          const before = doc.querySelectorAll(".line:not(.head)").length;
          const confirmBtn = [...doc.querySelectorAll(".actions button")].find((b) => b.textContent?.trim() === "确认？");
          confirmBtn?.click();
          return before;`,
        );
        await waitFor(
          () =>
            zoteroEval(
              port,
              `${frameExpr}
              return doc ? doc.querySelectorAll(".line:not(.head)").length < ${JSON.stringify(delCheck)} : false;`,
            ),
          { timeoutMs: 8_000, intervalMs: 200, label: "inline delete refreshed sessions tab" },
        );

        return {
          detail: `tabReuse=${openedTabID} · current=${filterCheck.currentCount} · empty=${filterCheck.emptyCount} · overflow=${overflow.scrollW}/${overflow.clientW} · 4 张截图`,
          screenshot: files.light,
          imageStats: lightStats,
        };
      } finally {
        await zoteroEval(
          port,
          `
          const win = Zotero.getMainWindow();
          if (${JSON.stringify(prevTheme?.hasPref ?? false)}) {
            Services.prefs.setIntPref("ui.systemUsesDarkTheme", ${JSON.stringify(prevTheme?.prefVal ?? 0)});
          } else {
            Services.prefs.clearUserPref("ui.systemUsesDarkTheme");
          }
          if (${JSON.stringify(prevTheme?.winDark ?? false)}) win.document.documentElement.setAttribute("data-dark", "");
          else win.document.documentElement.removeAttribute("data-dark");
          if (${JSON.stringify(prevSize?.w ?? 0)} > 0) win.resizeTo(${JSON.stringify(prevSize?.w ?? 1280)}, ${JSON.stringify(prevSize?.h ?? 800)});
          const tabID = ${JSON.stringify(openedTabID)};
          if (tabID && win.Zotero_Tabs?.close) win.Zotero_Tabs.close(tabID, { skipHistory: true, skipFocus: true });
          const ids = ${JSON.stringify(seededIds)};
          if (ids.length) await addon.sessions.removeMany(ids);
          const item2ID = ${JSON.stringify(secondItemID)};
          if (item2ID) await Zotero.Items.trashTx([item2ID]);
          return true;
        `,
        ).catch(() => {});
      }
    });

    // 11c. 入口接入、跨页跳转（含无 PDF 回退选中主条目）与侧栏实时同步
    await runScenario("11c-sessions-link", "会话管理入口、跨页跳转与侧栏同步", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const files = {
        menu: "11c-chat-menu.png",
        noPdf: "11c-open-no-pdf.png",
      };
      const seededIds = [];
      let noPdfItemID = null;
      let sessionsTabID = null;
      try {
        // 1. 校验顶部工具菜单包含「Gloss 会话管理」
        const hasToolsMenu = await zoteroEval(
          port,
          `
          const popup = Zotero.getMainWindow().document.getElementById("menu_ToolsPopup");
          return [...(popup?.querySelectorAll("menuitem") || [])].some(
            (el) => el.getAttribute("label") === "Gloss 会话管理",
          );`,
        );
        if (!hasToolsMenu) throw new Error("工具菜单缺少「Gloss 会话管理」");

        // 2. 切回样例 PDF 阅读器并展开聊天侧栏，准备两个同文献会话和一个无 PDF 文献会话
        const seeded = await zoteroEval(
          port,
          `
          const win = Zotero.getMainWindow();
          if (${JSON.stringify(createdItem.tabID || "")}) win.Zotero_Tabs?.select(${JSON.stringify(createdItem.tabID || "")});
          addon.context.refresh();
          addon.panel?.show();
          const ref1 = { libraryID: ${JSON.stringify(createdItem.libraryID)}, itemKey: ${JSON.stringify(createdItem.itemKey)} };
          const sPdfA = await addon.sessions.create(ref1, { activate: false });
          const sPdfB = await addon.sessions.create(ref1, { activate: false });
          await addon.sessions.rename(sPdfA.id, "跳转目标 PDF 会话 A");
          await addon.sessions.rename(sPdfB.id, "回退目标 PDF 会话 B");
          const item2 = new Zotero.Item("journalArticle");
          item2.libraryID = ${JSON.stringify(createdItem.libraryID)};
          item2.setField("title", "Gloss Smoke No-PDF Item");
          const item2ID = await item2.saveTx();
          const ref2 = { libraryID: item2.libraryID, itemKey: item2.key };
          const sNoPdf = await addon.sessions.create(ref2, { activate: false });
          await addon.sessions.rename(sNoPdf.id, "无 PDF 回退会话");
          return { item2ID, sPdfA: sPdfA.id, sPdfB: sPdfB.id, sNoPdf: sNoPdf.id };`,
        );
        noPdfItemID = seeded.item2ID;
        seededIds.push(seeded.sPdfA, seeded.sPdfB, seeded.sNoPdf);

        // 3. 打开侧栏 ... 菜单，验证同时保留「沉淀记忆」与新增「管理全部会话」，截图后点击进入管理页
        const chatMenu = await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              if (!doc) return null;
              const trigger = doc.querySelector('.topbar .gl-menu button');
              if (!doc.querySelector(".gl-menu-list")) trigger?.click();
              const items = [...doc.querySelectorAll('.gl-menu-list [role="menuitem"]')].map((el) => el.textContent?.trim() || "");
              return items.length ? items : null;`,
            ),
          { timeoutMs: 8_000, intervalMs: 200, label: "chat more menu opened" },
        );
        if (!chatMenu.includes("管理全部会话") || !chatMenu.some((t) => t.includes("记忆"))) {
          throw new Error(`侧栏菜单项异常：${JSON.stringify(chatMenu)}`);
        }
        await sleep(300);
        const menuStats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, files.menu),
          titleContains: "Zotero",
        });

        await zoteroEval(
          port,
          `
          const doc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
          const btn = [...(doc?.querySelectorAll('.gl-menu-list [role="menuitem"]') || [])].find((el) => el.textContent?.trim() === "管理全部会话");
          btn?.click();
          return true;`,
        );
        sessionsTabID = await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const win = Zotero.getMainWindow();
              const tab = (win.Zotero_Tabs._tabs || []).find((t) => t.type === "gloss-sessions");
              return tab && win.Zotero_Tabs.selectedID === tab.id ? tab.id : null;`,
            ),
          { timeoutMs: 8_000, intervalMs: 200, label: "sessions tab opened from chat menu" },
        );

        const tabFrameExpr = `
          const win = Zotero.getMainWindow();
          const tab = (win.Zotero_Tabs._tabs || []).find((t) => t.type === "gloss-sessions");
          const doc = tab && win.document.getElementById(tab.id)?.querySelector("iframe")?.contentDocument;
        `;
        const clickOpen = async (title) => {
          await waitFor(
            () =>
              zoteroEval(
                port,
                `${tabFrameExpr}
                if (!doc) return false;
                const row = [...doc.querySelectorAll(".line:not(.head)")].find((el) => el.textContent?.includes(${JSON.stringify(title)}));
                const btn = [...(row?.querySelectorAll(".actions button") || [])].find((b) => b.textContent?.trim() === "打开");
                if (!btn) return false;
                btn.click();
                return true;`,
              ),
            { timeoutMs: 8_000, intervalMs: 200, label: `open session ${title}` },
          );
        };

        // 4. 点击「跳转目标 PDF 会话 A」打开 → 切回已打开阅读器并激活 A
        await clickOpen("跳转目标 PDF 会话 A");
        await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const win = Zotero.getMainWindow();
              const chatDoc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              const dd = chatDoc?.querySelector(".topbar .dd-value")?.textContent?.trim();
              return win.Zotero_Tabs.selectedType === "reader" && dd === "跳转目标 PDF 会话 A";`,
            ),
          { timeoutMs: 8_000, intervalMs: 200, label: "jumped to reader with session A active" },
        );

        // 5. 外部删除当前活跃会话 A → 侧栏实时同步切换且不再停留在已删标题，且未卡 loading
        await zoteroEval(
          port,
          `await addon.sessions.removeMany([${JSON.stringify(seeded.sPdfA)}]);`,
        );
        await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const chatDoc = Zotero.getMainWindow().document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              const dd = chatDoc?.querySelector(".topbar .dd-value")?.textContent?.trim();
              const pickerReady = Boolean(chatDoc?.querySelector(".picker"));
              return Boolean(dd && dd !== "跳转目标 PDF 会话 A" && pickerReady);`,
            ),
          { timeoutMs: 8_000, intervalMs: 200, label: "chat sidebar synced after external delete" },
        );

        // 6. 切回会话管理页，点击「无 PDF 回退会话」打开 → 选中主条目并切回对话侧栏
        await zoteroEval(port, `addon.openSessions();`);
        await clickOpen("无 PDF 回退会话");
        await waitFor(
          () =>
            zoteroEval(
              port,
              `
              const win = Zotero.getMainWindow();
              const selected = win.ZoteroPane?.getSelectedItems?.() || [];
              const chatDoc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
              const dd = chatDoc?.querySelector(".topbar .dd-value")?.textContent?.trim();
              return (
                win.Zotero_Tabs.selectedType === "library" &&
                selected.some((i) => i.id === ${JSON.stringify(noPdfItemID)}) &&
                dd === "无 PDF 回退会话"
              );`,
            ),
          { timeoutMs: 8_000, intervalMs: 200, label: "no-PDF fallback selected library item" },
        );
        await sleep(400);
        captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, files.noPdf),
          titleContains: "Zotero",
        });

        return {
          detail: `toolsMenu=ok · chatMenu=ok · openReader=ok · liveSync=ok · noPdfFallback=ok`,
          screenshot: files.menu,
          imageStats: menuStats,
        };
      } finally {
        await zoteroEval(
          port,
          `
          const win = Zotero.getMainWindow();
          if (${JSON.stringify(sessionsTabID)} && win.Zotero_Tabs?.close) {
            win.Zotero_Tabs.close(${JSON.stringify(sessionsTabID)}, { skipHistory: true, skipFocus: true });
          }
          const ids = ${JSON.stringify(seededIds)};
          if (ids.length) await addon.sessions.removeMany(ids);
          if (${JSON.stringify(noPdfItemID)}) await Zotero.Items.trashTx([${JSON.stringify(noPdfItemID)}]);
          if (${JSON.stringify(createdItem.tabID || "")}) win.Zotero_Tabs?.select(${JSON.stringify(createdItem.tabID || "")});
          addon.panel?.hide();
          return true;`,
        ).catch(() => {});
      }
    });

    const resolveLive = createLiveConfigResolver(opts);
    let bench;
    if (opts.benchmark) {
      const { prepareBenchmark } = await import("./smoke-bench.mjs");
      bench = await prepareBenchmark(tmpRoot, (await resolveLive()).config.model);
    }
    for (const [id, title, run, task] of [
      ["12-live-agent", "真实主 Agent 多轮读论文与工具调用", runLiveAgent],
      ["13-live-outline", "真实文章脉络生成", runLiveOutline],
      ...(bench?.tasks ?? []),
    ]) {
      await runScenario(id, title, async () => {
        const selection = await resolveLive();
        if (selection.skipped) return selection;
        if (!createdItem) throw new Error("缺少冒烟样例附件");

        const empty = await zoteroEval(
          port,
          'return addon.getSettings("draft").apiKey === "";',
        ).catch(() => false);
        if (empty !== true)
          throw new Error("无法确认隔离配置的 API Key 为空，请移除 --skip-build 后重试");
        try {
          const evaluate = (code, timeoutMs) => zoteroEval(port, code, timeoutMs);
          const fixture = task ? await task.importItem(evaluate) : createdItem;
          return await run({
            config: selection.config,
            createdItem: fixture,
            paper: task?.paper,
            zoteroEval: evaluate,
            outDir: task?.outDir ?? outDir,
          });
        } catch (error) {
          // 禁止将宿主求值代码、上游响应和凭据带入控制台或报告。
          const code =
            typeof error?.code === "string" && /^LIVE_[A-Z_]{1,40}$/.test(error.code)
              ? error.code
              : "LIVE_FAILED";
          throw new Error(code);
        }
      });
    }
    if (existsSync(path.join(outDir, "trace.jsonl"))) await archiveTrace(outDir);
    if (bench)
      execFileSync(
        process.execPath,
        [path.join(ROOT, "scripts/bench-score.mjs"), bench.directory],
        { stdio: "inherit" },
      );
  } finally {
    if (opts.keep) {
      console.log(
        `[smoke] --keep enabled; leaving Zotero PID=${child?.pid ?? "n/a"} and profile ${tmpRoot}`,
      );
    } else {
      stopProcessTree(child?.pid);
      xvfb?.stop();
      await sleep(500);
      await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  }

  const totalDurationMs = Date.now() - totalStart;
  const passed = scenarios.length > 0 && scenarios.every((s) => s.passed || s.skipped);
  const report = {
    timestamp: new Date().toISOString(),
    zoteroBin,
    port,
    passed,
    totalDurationMs,
    scenarios,
  };

  await writeFile(path.join(outDir, "report.json"), JSON.stringify(report, null, 2), "utf8");
  await writeFile(path.join(outDir, "index.html"), renderSmokeReportHtml(report), "utf8");

  const passCount = scenarios.filter((s) => s.passed).length;
  console.log(
    `\n[smoke] Summary: ${passCount}/${scenarios.length} passed, ${scenarios.filter((s) => s.skipped).length} skipped in ${totalDurationMs} ms`,
  );
  console.log(`[smoke] Report: ${path.join(outDir, "index.html")}`);
  if (!passed) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[smoke] Fatal:", err);
  process.exit(1);
});
