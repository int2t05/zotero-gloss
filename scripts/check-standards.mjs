/**
 * 仓库机械规范检查脚本：
 * 1. 禁止旧命名空间与品牌硬编码紫色回流；
 * 2. 禁止过程性文档进入 docs/；
 * 3. 对核心契约文件执行显式 any 棘轮上限（只降不升）；
 * 4. 禁止 src/web/ 回流 window.alert()，并禁止 chat.tsx / quick.tsx 回流原生 <select> / <details>。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["src", "addon", "scripts", "test"];
const SELF_REL = path.join("scripts", "check-standards.mjs");
const TEXT_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".css", ".html", ".xhtml", ".json"]);
// 跳过构建生成产物与第三方 vendor 目录，避免误报或扫描大体积压缩包
const SKIP_REL_PATHS = new Set([
  path.join("addon", "content", "vendor"),
  path.join("addon", "content", "core.js"),
  path.join("addon", "content", "chat.js"),
  path.join("addon", "content", "settings.js"),
]);

// 旧命名空间与已清理的品牌紫蓝主题色
const FORBIDDEN_PATTERN =
  /coread|zoteropi|zotero-pi-agent|\.zp-|--zp-|\.zpo-|--zpo-|\.zpi-|--zpi-|coread\.doosam\.uk|#6d5bd0|#a497ff/gi;

// docs/ 仅保留正式长期文档，拦截常见过程性文件名
const PROCESS_DOC_PATTERN = /(^|[-_.])(plan|spec|ticket|todo|wip|notes)([-_.]|\.md$)/i;

// 显式 any 棘轮上限（减少后请同步下调）
const ANY_RATCHET = new Map([
  [path.join("src", "shared", "protocol.ts"), 9],
  [path.join("src", "core", "agents", "engine-types.ts"), 4],
]);

// 已收口到 <Dropdown> / <Menu> 原语的入口文件，禁止原生 <select> / <details> 回流
const NO_NATIVE_MENU_FILES = new Set([
  path.join("src", "web", "chat.tsx"),
  path.join("src", "web", "quick.tsx"),
]);
const NATIVE_MENU_PATTERN = /<(select|details)\b/;
// 拦截 window.alert / globalThis.alert 以及裸 alert()，排除 obj.alert() 等方法调用
const WINDOW_ALERT_PATTERN = /(?:(?:\b(?:window|globalThis)\.)|(?<![.\w$]))alert\s*\(/;

/** 递归收集目录下所有文件（返回相对路径） */
function walk(relDir, out = []) {
  const fullDir = path.join(ROOT, relDir);
  for (const entry of readdirSync(fullDir)) {
    const rel = path.join(relDir, entry);
    if (SKIP_REL_PATHS.has(rel)) continue;
    const stat = statSync(path.join(ROOT, rel));
    if (stat.isDirectory()) {
      walk(rel, out);
    } else {
      out.push(rel);
    }
  }
  return out;
}

const errors = [];

// 1. 禁词/禁色扫描
for (const dir of SCAN_DIRS) {
  for (const rel of walk(dir)) {
    if (rel === SELF_REL) continue;
    if (!TEXT_EXTS.has(path.extname(rel))) continue;
    const content = readFileSync(path.join(ROOT, rel), "utf8");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      FORBIDDEN_PATTERN.lastIndex = 0;
      const match = FORBIDDEN_PATTERN.exec(lines[i]);
      if (match) {
        errors.push(`[namespace/color] ${rel}:${i + 1} 命中禁用标识 "${match[0]}"`);
      }
    }
  }
}

// 2. docs/ 过程性文档命名检查
for (const rel of walk("docs")) {
  if (path.extname(rel) !== ".md") continue;
  const base = path.basename(rel);
  if (PROCESS_DOC_PATTERN.test(base)) {
    errors.push(`[process-doc] ${rel} 疑似过程性文档，请改放 GitHub Issues`);
  }
}

// 3. 契约文件显式 any 棘轮
for (const [rel, maxCount] of ANY_RATCHET.entries()) {
  const content = readFileSync(path.join(ROOT, rel), "utf8");
  const matches = content.match(/\bany\b/g) || [];
  if (matches.length > maxCount) {
    errors.push(`[any-ratchet] ${rel} 显式 any 数量 ${matches.length} 超过上限 ${maxCount}`);
  } else if (matches.length < maxCount) {
    console.log(`[any-ratchet] ${rel} 已降至 ${matches.length}/${maxCount}，可顺手下调上限`);
  }
}

// 4. UI 原语回流拦截（仅检查非注释代码行）
for (const rel of walk(path.join("src", "web"))) {
  const ext = path.extname(rel);
  if (ext !== ".ts" && ext !== ".tsx") continue;
  const lines = readFileSync(path.join(ROOT, rel), "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i].replace(/\/\*.*?\*\//g, "");
    const trimmed = code.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
    if (WINDOW_ALERT_PATTERN.test(code)) {
      errors.push(`[ui-primitive] ${rel}:${i + 1} 禁止使用 alert()，请改用 useNotice / <Notice> / <Toast>`);
    }
    if (NO_NATIVE_MENU_FILES.has(rel)) {
      const m = NATIVE_MENU_PATTERN.exec(code);
      if (m) {
        errors.push(`[ui-primitive] ${rel}:${i + 1} 禁止原生 <${m[1]}>，请改用 <Dropdown> 或 <Menu>`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error("Standards check failed:");
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log("Standards check passed.");
