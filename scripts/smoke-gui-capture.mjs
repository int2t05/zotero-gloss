/**
 * 跨平台窗口截图与 Linux Xvfb 适配器（供 scripts/smoke-gui.mjs 使用）。
 * - Windows: Win32 CopyFromScreen（异常回退 PrintWindow）+ System.Drawing 像素采样
 * - Linux: xdotool 定位窗口 + ImageMagick import 截图 + Python PIL 像素采样
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import {
  evaluateImageStats,
  parseXdotoolGeometry,
  pickXDisplay,
  selectLinuxWindow,
} from "./smoke-gui-helpers.mjs";

/** PowerShell Win32 窗口截图脚本：按 PID 找窗口、优先 CopyFromScreen（异常回退 PrintWindow）并返回采样统计 JSON。 */
export const CAPTURE_PS1 = `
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
$cols = [int][Math]::Ceiling($w / $stepX)
$rows = [int][Math]::Ceiling($h / $stepY)
$isBlack = New-Object 'bool[]' ($cols * $rows)
$total = 0
$blackCount = 0
for ($ci = 0; $ci -lt $cols; $ci++) {
  $x = $ci * $stepX
  for ($ri = 0; $ri -lt $rows; $ri++) {
    $y = $ri * $stepY
    $px = $bmp.GetPixel($x, $y)
    [void]$colors.Add($px.ToArgb())
    $lum = 0.299 * $px.R + 0.587 * $px.G + 0.114 * $px.B
    if ($lum -lt $minLum) { $minLum = $lum }
    if ($lum -gt $maxLum) { $maxLum = $lum }
    $total++
    if ($px.R -le 4 -and $px.G -le 4 -and $px.B -le 4) {
      $isBlack[$ri * $cols + $ci] = $true
      $blackCount++
    }
  }
}
$bmp.Dispose()

$visited = New-Object 'bool[]' ($cols * $rows)
$maxBlock = 0
$queue = New-Object System.Collections.Generic.Queue[int]
for ($idx = 0; $idx -lt $isBlack.Length; $idx++) {
  if (-not $isBlack[$idx] -or $visited[$idx]) { continue }
  $visited[$idx] = $true
  $queue.Enqueue($idx)
  $size = 0
  while ($queue.Count -gt 0) {
    $cur = $queue.Dequeue()
    $size++
    $r = [int]($cur / $cols)
    $c = $cur % $cols
    if ($r -gt 0) {
      $n = $cur - $cols
      if ($isBlack[$n] -and -not $visited[$n]) { $visited[$n] = $true; $queue.Enqueue($n) }
    }
    if ($r + 1 -lt $rows) {
      $n = $cur + $cols
      if ($isBlack[$n] -and -not $visited[$n]) { $visited[$n] = $true; $queue.Enqueue($n) }
    }
    if ($c -gt 0) {
      $n = $cur - 1
      if ($isBlack[$n] -and -not $visited[$n]) { $visited[$n] = $true; $queue.Enqueue($n) }
    }
    if ($c + 1 -lt $cols) {
      $n = $cur + 1
      if ($isBlack[$n] -and -not $visited[$n]) { $visited[$n] = $true; $queue.Enqueue($n) }
    }
  }
  if ($size -gt $maxBlock) { $maxBlock = $size }
}
$blackRatio = if ($total -gt 0) { [Math]::Round($blackCount / $total, 4) } else { 0 }
$maxBlockRatio = if ($total -gt 0) { [Math]::Round($maxBlock / $total, 4) } else { 0 }

@{
  width = $w
  height = $h
  uniqueColors = $colors.Count
  brightnessSpread = [Math]::Round($maxLum - $minLum, 1)
  blackPixelRatio = $blackRatio
  largestBlackBlockRatio = $maxBlockRatio
  title = $chosen.Title
  hwnd = $chosen.Hwnd.ToInt64()
} | ConvertTo-Json -Compress
`;

/** 在 Linux 上启动独立 Xvfb 虚拟显示器，避免打扰物理桌面或被锁屏/外部窗口遮挡。 */
export async function startXvfb(waitFor) {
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
xs = list(range(0, w, step_x))
ys = list(range(0, h, step_y))
cols, rows = len(xs), len(ys)
is_black = [[False] * cols for _ in range(rows)]
black_count = 0
for ci, x in enumerate(xs):
    for ri, y in enumerate(ys):
        r, g, b = px[x, y]
        colors.add((r, g, b))
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        if lum < min_lum: min_lum = lum
        if lum > max_lum: max_lum = lum
        if r <= 4 and g <= 4 and b <= 4:
            is_black[ri][ci] = True
            black_count += 1
total = cols * rows
visited = [[False] * cols for _ in range(rows)]
max_block = 0
for ri in range(rows):
    for ci in range(cols):
        if not is_black[ri][ci] or visited[ri][ci]:
            continue
        visited[ri][ci] = True
        stack = [(ri, ci)]
        size = 0
        while stack:
            cr, cc = stack.pop()
            size += 1
            for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nr, nc = cr + dr, cc + dc
                if 0 <= nr < rows and 0 <= nc < cols and is_black[nr][nc] and not visited[nr][nc]:
                    visited[nr][nc] = True
                    stack.append((nr, nc))
        if size > max_block:
            max_block = size
print(json.dumps({
    "width": w,
    "height": h,
    "uniqueColors": len(colors),
    "brightnessSpread": round(max_lum - min_lum, 1),
    "blackPixelRatio": round(black_count / total, 4) if total else 0,
    "largestBlackBlockRatio": round(max_block / total, 4) if total else 0,
}))
`;
  const raw = execFileSync("python3", ["-c", script, outPath], { encoding: "utf8" }).trim();
  return JSON.parse(raw);
}

/** 使用 Win32（Windows）或 X11 xdotool + ImageMagick import（Linux）截取测试 Zotero 窗口并校验非空白。 */
export function captureWindow({ captureScript, display, pid, outPath, titleContains = "" }) {
  if (process.platform === "linux") {
    const env = display ? { ...process.env, DISPLAY: display } : process.env;
    const wins = listLinuxWindows(pid, env);
    const chosen = selectLinuxWindow(wins, titleContains);
    if (!chosen) {
      throw new Error(
        `未找到 PID=${pid} 的可见 Zotero 窗口（DISPLAY=${display || process.env.DISPLAY || "unset"}）`,
      );
    }
    execFileSync("import", ["-window", chosen.id, outPath], { env });
    const stats = {
      ...sampleImageStatsLinux(outPath),
      title: chosen.title,
      hwnd: Number(chosen.id),
    };
    const verdict = evaluateImageStats(stats);
    if (!verdict.ok) {
      throw new Error(`截图校验失败：${verdict.reason}`);
    }
    return stats;
  }
  if (process.platform !== "win32") {
    throw new Error(`当前平台 ${process.platform} 暂不支持窗口截图`);
  }
  const args = [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    captureScript,
    "-TargetPid",
    String(pid),
    "-OutPath",
    outPath,
  ];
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
