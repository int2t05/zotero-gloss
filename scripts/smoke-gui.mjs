/**
 * Zotero GUI 冒烟测试 CLI（零 LLM 调用）：
 * - 在隔离的临时 Zotero Profile 中自动安装 dev XPI（含 /gloss/eval）
 * - 逐场景断言 Zotero 主窗口、Gloss 菜单/偏好设置、PDF 阅读器工具栏、
 *   聊天侧栏 iframe、文章脉络面板与独立设置窗口
 * - 通过 Win32 CopyFromScreen（异常回退 PrintWindow）截取真实窗口像素并做非空白校验
 * - 输出产物到 build/smoke/（*.png、report.json、index.html）
 *
 * 用法：
 *   npm run smoke:gui
 *   node scripts/smoke-gui.mjs [--zotero <path>] [--keep] [--skip-build] [--port <n>] [--timeout <ms>] [--out <dir>]
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSampleOutline,
  buildSeededPrefs,
  evaluateImageStats,
  generateSamplePdf,
  parseSmokeArgs,
  parseXdotoolGeometry,
  pickXDisplay,
  renderSmokeReportHtml,
  selectLinuxWindow,
} from "./smoke-gui-helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ID = "gloss@gloss.local";

/** PowerShell Win32 窗口截图脚本：按 PID 找窗口、优先 CopyFromScreen（异常回退 PrintWindow）并返回采样统计 JSON。 */
const CAPTURE_PS1 = `
param(
  [int]$TargetPid,
  [string]$OutPath,
  [string]$TitleContains = ""
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class WinCap {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool RedrawWindow(IntPtr hWnd, IntPtr lprcUpdate, IntPtr hrgnUpdate, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public class WinInfo {
    public IntPtr Hwnd;
    public int Width;
    public int Height;
    public string Title;
  }
  public static List<WinInfo> FindWindows(uint targetPid) {
    var list = new List<WinInfo>();
    EnumWindows((hWnd, lParam) => {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid != targetPid || !IsWindowVisible(hWnd)) return true;
      RECT r;
      if (!GetWindowRect(hWnd, out r)) return true;
      int w = r.Right - r.Left;
      int h = r.Bottom - r.Top;
      if (w < 120 || h < 80) return true;
      int len = GetWindowTextLength(hWnd);
      var sb = new StringBuilder(Math.Max(1, len + 1));
      if (len > 0) GetWindowText(hWnd, sb, len + 1);
      list.Add(new WinInfo { Hwnd = hWnd, Width = w, Height = h, Title = sb.ToString() });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
[WinCap]::SetProcessDPIAware() | Out-Null

# 将目标进程及子进程 PID 归并，避免 Zotero 多进程架构漏匹配
$pids = New-Object System.Collections.Generic.HashSet[uint32]
[void]$pids.Add([uint32]$TargetPid)
try {
  $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $TargetPid" -ErrorAction SilentlyContinue
  foreach ($c in $children) { [void]$pids.Add([uint32]$c.ProcessId) }
} catch {}

$wins = @()
foreach ($p in $pids) {
  $wins += [WinCap]::FindWindows($p)
}
if ($wins.Count -eq 0) {
  throw "未找到 PID=$TargetPid 的可见 Zotero 窗口"
}

$chosen = $null
if ($TitleContains) {
  $chosen = $wins | Where-Object { $_.Title -like "*$TitleContains*" } | Sort-Object { $_.Width * $_.Height } -Descending | Select-Object -First 1
}
if (-not $chosen) {
  $chosen = $wins | Sort-Object { $_.Width * $_.Height } -Descending | Select-Object -First 1
}

if ([WinCap]::IsIconic($chosen.Hwnd)) {
  [WinCap]::ShowWindow($chosen.Hwnd, 9) | Out-Null
  Start-Sleep -Milliseconds 300
}
# 临时置顶窗口，防止外部浏览器/弹窗遮挡 CopyFromScreen 截图
$TOPMOST = [IntPtr]::new(-1)
$NOTOPMOST = [IntPtr]::new(-2)
$SWP_FLAGS = 0x0001 -bor 0x0002 -bor 0x0040
$bmp = $null
$gfx = $null
[WinCap]::SetWindowPos($chosen.Hwnd, $TOPMOST, 0, 0, 0, 0, $SWP_FLAGS) | Out-Null
try {
  [WinCap]::SetForegroundWindow($chosen.Hwnd) | Out-Null
  [WinCap]::RedrawWindow($chosen.Hwnd, [IntPtr]::Zero, [IntPtr]::Zero, 0x0185) | Out-Null
  Start-Sleep -Milliseconds 250

  $rect = New-Object WinCap+RECT
  [WinCap]::GetWindowRect($chosen.Hwnd, [ref]$rect) | Out-Null
  $w = $rect.Right - $rect.Left
  $h = $rect.Bottom - $rect.Top
  if ($w -lt 120 -or $h -lt 80) {
    throw "目标窗口尺寸异常: \${w}x\${h}"
  }

  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $gfx = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    # 优先 CopyFromScreen 截取实时合成像素（避免 Gecko 硬件加速下 PrintWindow 返回旧帧）
    $gfx.CopyFromScreen($rect.Left, $rect.Top, 0, 0, $bmp.Size)
  } catch {
    $hdc = $gfx.GetHdc()
    try {
      $ok = [WinCap]::PrintWindow($chosen.Hwnd, $hdc, 2)
      if (-not $ok) {
        [void][WinCap]::PrintWindow($chosen.Hwnd, $hdc, 0)
      }
    } finally {
      $gfx.ReleaseHdc($hdc)
    }
  }
} finally {
  if ($gfx) { $gfx.Dispose() }
  [WinCap]::SetWindowPos($chosen.Hwnd, $NOTOPMOST, 0, 0, 0, 0, $SWP_FLAGS) | Out-Null
}

$parentDir = Split-Path -Parent $OutPath
if ($parentDir -and -not (Test-Path $parentDir)) {
  New-Item -ItemType Directory -Force -Path $parentDir | Out-Null
}
$bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)

$colors = New-Object System.Collections.Generic.HashSet[int]
$minLum = 255.0
$maxLum = 0.0
$stepX = [Math]::Max(1, [int]($w / 24))
$stepY = [Math]::Max(1, [int]($h / 24))
for ($x = 0; $x -lt $w; $x += $stepX) {
  for ($y = 0; $y -lt $h; $y += $stepY) {
    $px = $bmp.GetPixel($x, $y)
    [void]$colors.Add($px.ToArgb())
    $lum = 0.299 * $px.R + 0.587 * $px.G + 0.114 * $px.B
    if ($lum -lt $minLum) { $minLum = $lum }
    if ($lum -gt $maxLum) { $maxLum = $lum }
  }
}
$bmp.Dispose()

@{
  width = $w
  height = $h
  uniqueColors = $colors.Count
  brightnessSpread = [Math]::Round($maxLum - $minLum, 1)
  title = $chosen.Title
  hwnd = $chosen.Hwnd.ToInt64()
} | ConvertTo-Json -Compress
`;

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
      const fromPath = execFileSync("which", ["zotero"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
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
async function zoteroEval(port, code, timeoutMs = 15_000) {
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
  throw new Error(`等待超时（${label}）：${lastErr ? String(lastErr.message || lastErr) : "条件未成立"}`);
}

/** 在 Linux 上启动独立 Xvfb 虚拟显示器，避免打扰物理桌面或被锁屏/外部窗口遮挡。 */
async function startXvfb() {
  const existing = [];
  if (existsSync("/tmp/.X11-unix")) {
    for (const name of readdirSync("/tmp/.X11-unix")) {
      const m = name.match(/^X(\d+)$/);
      if (m) existing.push(Number(m[1]));
    }
  }
  const display = pickXDisplay(existing, 99);
  const displayNum = display.slice(1);
  const sockPath = `/tmp/.X11-unix/X${displayNum}`;
  const proc = spawn("Xvfb", [display, "-screen", "0", "1280x900x24", "-nolisten", "tcp"], {
    stdio: "ignore",
    detached: false,
  });
  let spawnErr = null;
  let exitInfo = null;
  proc.on("error", (err) => {
    spawnErr = err;
  });
  proc.on("exit", (code, signal) => {
    exitInfo = `code=${code ?? "null"}, signal=${signal ?? "null"}`;
  });
  try {
    await waitFor(
      async () => {
        if (spawnErr) throw spawnErr;
        if (exitInfo) throw new Error(`Xvfb ${display} 提前退出（${exitInfo}）`);
        return existsSync(sockPath);
      },
      { timeoutMs: 8000, intervalMs: 150, label: `Xvfb ${display} ready` },
    );
  } catch (err) {
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    throw err;
  }
  return {
    display,
    stop: () => {
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
    },
  };
}

/** 通过 xdotool 枚举目标 PID 及其子进程下的可见 X11 窗口。 */
function listLinuxWindows(rootPid, env) {
  const pids = new Set([String(rootPid)]);
  try {
    const out = execFileSync("ps", ["-o", "pid=", "--ppid", String(rootPid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of out.split(/\r?\n/)) {
      const p = line.trim();
      if (/^\d+$/.test(p)) pids.add(p);
    }
  } catch {
    // ignore
  }
  const ids = new Set();
  for (const p of pids) {
    try {
      const out = execFileSync("xdotool", ["search", "--onlyvisible", "--pid", p], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of out.split(/\r?\n/)) {
        const id = line.trim();
        if (/^\d+$/.test(id)) ids.add(id);
      }
    } catch {
      // 该 PID 可能暂无可见窗口
    }
  }
  const wins = [];
  for (const id of ids) {
    try {
      const geomOut = execFileSync("xdotool", ["getwindowgeometry", "--shell", id], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const { width, height } = parseXdotoolGeometry(geomOut);
      let title = "";
      try {
        title = execFileSync("xdotool", ["getwindowname", id], {
          encoding: "utf8",
          env,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
      } catch {
        // ignore
      }
      wins.push({ id, width, height, title });
    } catch {
      // 窗口可能刚关闭
    }
  }
  return wins;
}

/** 通过 python3 PIL 采样截图尺寸与像素分布（与 Windows 校验口径一致）。 */
function sampleImageStatsLinux(outPath) {
  const script = `
import json, sys
from PIL import Image
img = Image.open(sys.argv[1]).convert("RGB")
w, h = img.size
px = img.load()
colors = set()
min_lum, max_lum = 255.0, 0.0
step_x = max(1, w // 24)
step_y = max(1, h // 24)
for x in range(0, w, step_x):
    for y in range(0, h, step_y):
        r, g, b = px[x, y]
        colors.add((r, g, b))
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        if lum < min_lum: min_lum = lum
        if lum > max_lum: max_lum = lum
print(json.dumps({
    "width": w,
    "height": h,
    "uniqueColors": len(colors),
    "brightnessSpread": round(max_lum - min_lum, 1),
}))
`;
  const raw = execFileSync("python3", ["-c", script, outPath], { encoding: "utf8" }).trim();
  return JSON.parse(raw);
}

/** 使用 Win32（Windows）或 X11 xdotool + ImageMagick import（Linux）截取测试 Zotero 窗口并校验非空白。 */
function captureWindow({ captureScript, display, pid, outPath, titleContains = "" }) {
  if (process.platform === "linux") {
    const env = display ? { ...process.env, DISPLAY: display } : process.env;
    const wins = listLinuxWindows(pid, env);
    const chosen = selectLinuxWindow(wins, titleContains);
    if (!chosen) {
      throw new Error(`未找到 PID=${pid} 的可见 Zotero 窗口（DISPLAY=${display || process.env.DISPLAY || "unset"}）`);
    }
    execFileSync("import", ["-window", chosen.id, outPath], { env });
    const stats = { ...sampleImageStatsLinux(outPath), title: chosen.title, hwnd: Number(chosen.id) };
    const verdict = evaluateImageStats(stats);
    if (!verdict.ok) {
      throw new Error(`截图校验失败：${verdict.reason}`);
    }
    return stats;
  }
  if (process.platform !== "win32") {
    throw new Error(`当前平台 ${process.platform} 暂不支持窗口截图`);
  }
  const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", captureScript, "-TargetPid", String(pid), "-OutPath", outPath];
  if (titleContains) args.push("-TitleContains", titleContains);
  let lastLine = "";
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const raw = execFileSync("pwsh", args, { encoding: "utf8" }).trim();
      lastLine = raw.split(/\r?\n/).filter(Boolean).at(-1) || "";
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400 * attempt);
      }
    }
  }
  if (lastErr) throw lastErr;
  const stats = JSON.parse(lastLine);
  const verdict = evaluateImageStats(stats);
  if (!verdict.ok) {
    throw new Error(`截图校验失败：${verdict.reason}`);
  }
  return stats;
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
  const totalStart = Date.now();
  const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
  const outDir = path.resolve(ROOT, opts.outDir);
  // 每轮运行前清理旧产物，避免将上轮陈旧截图误当作本轮验收依据
  await rm(outDir, { recursive: true, force: true }).catch(() => {});
  await mkdir(outDir, { recursive: true });

  if (!opts.skipBuild) {
    console.log("[smoke] Running npm run build:dev ...");
    execFileSync(process.execPath, [path.join(ROOT, "scripts/build.mjs"), "--dev"], { cwd: ROOT, stdio: "inherit" });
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
        passed: true,
        durationMs,
        detail: info?.detail || "",
        screenshot: info?.screenshot,
        imageStats: info?.imageStats,
      });
      console.log(`PASS (${durationMs} ms)`);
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
      xvfb = await startXvfb();
      zoteroEnv = { ...process.env, DISPLAY: xvfb.display, GDK_BACKEND: "x11", MOZ_ENABLE_WAYLAND: "0" };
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
        const res = await zoteroEval(port, "return { ok: Boolean(addon && Zotero.Gloss), version: addon?.version };", 3000);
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
      const stats = captureWindow({ captureScript, display: xvfb?.display, pid: child.pid, outPath: path.join(outDir, file), titleContains: "Zotero" });
      return { detail: `v${info.version} · 主窗口 "${info.title}"`, screenshot: file, imageStats: stats };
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
                const iframes = Array.from(doc.querySelectorAll("iframe, browser")).map((f) => ({
                  src: f.getAttribute("src") || "",
                  href: f.contentWindow?.location?.href || "",
                  appKids: f.contentDocument?.getElementById("app")?.children?.length || 0,
                }));
                const readyFrame = iframes.find((f) => (f.src.includes("gloss/content/settings.html") || f.href.includes("gloss/content/settings.html")) && f.appKids > 0);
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

        await sleep(500);
        const file = "02-menu-prefs.png";
        const stats = captureWindow({
          captureScript,
          display: xvfb?.display,
          pid: child.pid,
          outPath: path.join(outDir, file),
          titleContains: prefInfo.kind === "window" ? "设置" : "Zotero",
        });
        return { detail: `菜单项：${menu.join(" / ")} · ${prefInfo.kind}`, screenshot: file, imageStats: stats };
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

      await zoteroEval(port, "addon.panel?.hide(); await new Promise(r => Zotero.getMainWindow().requestAnimationFrame(() => Zotero.getMainWindow().requestAnimationFrame(r)));");
      await sleep(700);
      const file = "03-pdf-reader.png";
      const stats = captureWindow({ captureScript, display: xvfb?.display, pid: child.pid, outPath: path.join(outDir, file), titleContains: "Zotero" });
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
            return { children: app.children.length, mode: panel.getAttribute("data-mode") };
          `,
          ),
        { timeoutMs: 15_000, intervalMs: 300, label: "chat.html mounted" },
      );

      await sleep(600);
      const file = "04-chat-panel.png";
      const stats = captureWindow({ captureScript, display: xvfb?.display, pid: child.pid, outPath: path.join(outDir, file), titleContains: "Zotero" });
      return { detail: `mode=${chatInfo.mode} · #app 子节点 ${chatInfo.children}`, screenshot: file, imageStats: stats };
    });

    // 5. 注入确定性脉络数据并打开文章脉络面板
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
            const pill = win.document.querySelector(".glo-pill");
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
                pillHidden: pill?.hidden,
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
        throw new Error(`${err.message}\n  ctx=${JSON.stringify(outlineInfo)} diag=${JSON.stringify(lastGutterDiag)}`);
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
        return { tabOrder, gutterHeight, mutations };
      `,
      );
      if (sidebarHealth.tabOrder !== "999") {
        throw new Error(`#viewGlossOutline CSS order 异常：${JSON.stringify(sidebarHealth)}`);
      }
      if (sidebarHealth.gutterHeight < 120) {
        throw new Error(`脉络侧栏高度异常：${JSON.stringify(sidebarHealth)}`);
      }
      if (sidebarHealth.mutations >= 20) {
        throw new Error(`检测到阅读器 MutationObserver 高频自激（疑似卡顿死循环）：${JSON.stringify(sidebarHealth)}`);
      }
      const file = "05-outline-gutter.png";
      const stats = captureWindow({ captureScript, display: xvfb?.display, pid: child.pid, outPath: path.join(outDir, file), titleContains: "Zotero" });
      return {
        detail: `注入 ${outlineInfo.sections} 个章节 · DOM 文本 ${domInfo.textLen} 字 · h=${sidebarHealth.gutterHeight}px · order=${sidebarHealth.tabOrder} · mo=${sidebarHealth.mutations}/s · 原生和脉络按钮开关通过`,
        screenshot: file,
        imageStats: stats,
      };
    });

    // 6. 打开独立设置窗口
    await runScenario("06-settings-window", "独立设置窗口", async () => {
      await zoteroEval(port, "addon.openSettings();");
      const settingsInfo = await waitFor(
        () =>
          zoteroEval(
            port,
            `
            const w = Services.wm.getMostRecentWindow("gloss:settings");
            if (!w) return null;
            const app = w.document.getElementById("app");
            if (!app || app.children.length === 0) return null;
            const sections = app.querySelectorAll("section").length;
            return { title: w.document.title, sections };
          `,
          ),
        { timeoutMs: 15_000, intervalMs: 300, label: "gloss:settings window mounted" },
      );

      await sleep(600);
      const file = "06-settings-window.png";
      const stats = captureWindow({
        captureScript,
        display: xvfb?.display,
        pid: child.pid,
        outPath: path.join(outDir, file),
        titleContains: "Gloss 设置",
      });

      await zoteroEval(port, `Services.wm.getMostRecentWindow("gloss:settings")?.close();`);
      return {
        detail: `"${settingsInfo.title}" · ${settingsInfo.sections} 个设置分区`,
        screenshot: file,
        imageStats: stats,
      };
    });

    // 7. 聊天面板「结论」抽屉长文本独立滚动与展开/还原
    await runScenario("07-reading-conclusion", "结论抽屉滚动与展开/还原", async () => {
      if (!createdItem) throw new Error("前置样例 PDF 未创建");
      const longLines = Array.from(
        { length: 14 },
        (_, i) => `- 要点 ${i + 1}：通过长文本冒烟样例验证阅读抽屉工具栏固定、独立滚动区域与展开/还原切换（p. ${(i % 2) + 1}）。`,
      ).join("\n");
      const prep = await zoteroEval(
        port,
        `
        const ref = { libraryID: ${JSON.stringify(createdItem.libraryID)}, itemKey: ${JSON.stringify(createdItem.itemKey)} };
        const sessionId = await addon.sessions.activeSessionId(ref, true);
        const rt = await addon.sessions.open(sessionId);
        rt.meta.conclusion = ${JSON.stringify(longLines)};
        rt.conclusionSource = "auto";
        rt.scheduleEmit?.();
        addon.panel?.show();
        return { sessionId, hasConclusion: Boolean(rt.meta?.conclusion) };
      `,
      );
      if (!prep?.sessionId || !prep?.hasConclusion) {
        throw new Error(`未找到可注入结论的会话：${JSON.stringify(prep)}`);
      }
      const uiInfo = await waitFor(
        () =>
          zoteroEval(
            port,
            `
            const win = Zotero.getMainWindow();
            const frame = win.document.querySelector("#gloss-root iframe.gl-frame");
            const doc = frame?.contentDocument;
            if (!doc) return null;
            const byText = (sel, txt) => [...doc.querySelectorAll(sel)].find((el) => (el.textContent || "").trim() === txt);
            // 抽屉默认折叠：先打开顶部菜单并点击「正文与批注」
            if (!doc.querySelector(".reading-wrap")) {
              const item = byText('[role="menuitem"], button', "正文与批注");
              if (item) {
                item.click();
                return null;
              }
              const menuBtn = doc.querySelector('.gl-menu-trigger, button[aria-haspopup="menu"]');
              if (menuBtn) {
                menuBtn.click();
                return null;
              }
              return null;
            }
            const tabBtn = byText("button", "结论");
            if (!tabBtn) return null;
            if (tabBtn.getAttribute("aria-selected") !== "true") {
              tabBtn.click();
              return null;
            }
            const wrap = doc.querySelector(".reading-wrap");
            const scroll = doc.querySelector(".reading-scroll");
            const bar = doc.querySelector(".reading-conclusion-bar");
            if (!wrap || !scroll || !bar) return null;
            if (!wrap.classList.contains("is-expanded")) {
              const expandBtn = byText("button", "展开");
              if (!expandBtn) return null;
              expandBtn.click();
              return null;
            }
            const collapseBtn = byText("button", "还原");
            const scrollOverflow = scroll.scrollHeight > scroll.clientHeight;
            const barHeight = Math.round(bar.getBoundingClientRect().height);
            const scrollHeight = Math.round(scroll.clientHeight);
            return { expanded: true, hasCollapse: Boolean(collapseBtn), scrollOverflow, barHeight, scrollHeight };
          `,
          ),
        { timeoutMs: 15_000, intervalMs: 300, label: "reading conclusion drawer expanded" },
      );
      if (!uiInfo.expanded || !uiInfo.hasCollapse) {
        throw new Error(`结论抽屉展开状态异常：${JSON.stringify(uiInfo)}`);
      }
      if (uiInfo.barHeight < 20 || uiInfo.scrollHeight < 80) {
        throw new Error(`结论抽屉布局尺寸异常：${JSON.stringify(uiInfo)}`);
      }
      await sleep(500);
      const file = "07-reading-conclusion.png";
      const stats = captureWindow({ captureScript, display: xvfb?.display, pid: child.pid, outPath: path.join(outDir, file), titleContains: "Zotero" });
      await zoteroEval(
        port,
        `
        const win = Zotero.getMainWindow();
        const doc = win.document.querySelector("#gloss-root iframe.gl-frame")?.contentDocument;
        const collapseBtn = doc ? [...doc.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "还原") : null;
        collapseBtn?.click();
      `,
      );
      return {
        detail: `expanded=${uiInfo.expanded} · bar=${uiInfo.barHeight}px · scroll=${uiInfo.scrollHeight}px · overflow=${uiInfo.scrollOverflow}`,
        screenshot: file,
        imageStats: stats,
      };
    });
  } finally {
    if (opts.keep) {
      console.log(`[smoke] --keep enabled; leaving Zotero PID=${child?.pid ?? "n/a"} and profile ${tmpRoot}`);
    } else {
      stopProcessTree(child?.pid);
      xvfb?.stop();
      await sleep(500);
      await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  }

  const totalDurationMs = Date.now() - totalStart;
  const passed = scenarios.length > 0 && scenarios.every((s) => s.passed);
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
  console.log(`\n[smoke] Summary: ${passCount}/${scenarios.length} passed in ${totalDurationMs} ms`);
  console.log(`[smoke] Report: ${path.join(outDir, "index.html")}`);
  if (!passed) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[smoke] Fatal:", err);
  process.exit(1);
});
