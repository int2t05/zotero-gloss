/**
 * 仓库机械规范检查脚本：
 * 1. 禁止旧命名空间与品牌硬编码紫色回流；
 * 2. 禁止过程性文档进入 docs/；
 * 3. 对核心契约文件执行显式 any 棘轮上限（只降不升）。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["src", "addon", "scripts", "test"];
const SELF_REL = path.join("scripts", "check-standards.mjs");
const TEXT_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".css", ".html", ".xhtml", ".json"]);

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

/** 递归收集目录下所有文件（返回相对路径） */
function walk(relDir, out = []) {
  const fullDir = path.join(ROOT, relDir);
  for (const entry of readdirSync(fullDir)) {
    const rel = path.join(relDir, entry);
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

if (errors.length > 0) {
  console.error("Standards check failed:");
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log("Standards check passed.");
