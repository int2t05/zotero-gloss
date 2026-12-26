/**
 * 仓库机械规范检查脚本：
 * 1. 禁止旧命名空间与品牌硬编码紫色回流；
 * 2. 禁止过程性文档进入 docs/，拦截已退役标识与 Markdown 相对死链；
 * 3. 对 src/ 下的 TypeScript 文件执行显式 any 棘轮上限（只降不升）；
 * 4. 禁止 src/web/ 回流 alert() / window.alert() / globalThis.alert()，并禁止 chat.tsx / quick.tsx 回流原生 <select> / <details>。
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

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

// 已退役的旧批注工具、旧脉络关系样式与旧 8 色语义标识（跳过 docs/adr/ 与 test/）
const RETIRED_PATTERN =
  /create_note_annotation|createNoteAnnotation|\.glo-rel-contrasts|\b(?:magenta|orange)\b|洋红/g;
const MARKDOWN_LINK_PATTERN = /\[[^\]]*\]\(([^)#?\s]+)(?:[?#][^)]*)?\)/g;

// docs/ 仅保留正式长期文档，拦截常见过程性文件名
const PROCESS_DOC_PATTERN = /(^|[-_.])(plan|spec|ticket|todo|wip|notes)([-_.]|\.md$)/i;

// 显式 any 棘轮上限（减少后请同步下调）
const ANY_RATCHET = new Map([
  ["src/core/annotation/annotate.ts", 13],
  ["src/core/annotation/annotation-tools.ts", 1],
  ["src/core/integrations/common.ts", 9],
  ["src/core/integrations/library/library-tools.ts", 1],
  ["src/core/integrations/web/academic.ts", 3],
  ["src/core/integrations/web/web.ts", 12],
  ["src/core/outline/outline-schema.ts", 11],
  ["src/core/outline/outline.ts", 7],
  ["src/core/outline/sdt-jump.ts", 5],
  ["src/core/outline/ui/dom-helpers.ts", 2],
  ["src/core/outline/ui/index.ts", 6],
  ["src/core/outline/ui/menus.ts", 1],
  ["src/core/outline/ui/native-sidebar.ts", 13],
  ["src/core/outline/ui/overlay.ts", 6],
  ["src/core/outline/ui/reader-view.ts", 18],
  ["src/core/outline/ui/types.ts", 3],
  ["src/core/pdf/paper.ts", 16],
  ["src/core/pdf/vision.ts", 3],
  ["src/core/platform/config.ts", 4],
  ["src/core/platform/context.ts", 1],
  ["src/core/platform/dev.ts", 3],
  ["src/core/platform/events.ts", 4],
  ["src/core/platform/index.ts", 12],
  ["src/core/platform/polyfill.ts", 5],
  ["src/core/platform/reader-utils.ts", 25],
  ["src/core/platform/ui/mark.ts", 2],
  ["src/core/platform/ui/panel.ts", 2],
  ["src/core/runtime/agents/engine-types.ts", 3],
  ["src/core/runtime/agents/engine.ts", 13],
  ["src/core/runtime/agents/event-translator.ts", 13],
  ["src/core/runtime/agents/parsers.ts", 6],
  ["src/core/runtime/agents/proc.ts", 4],
  ["src/core/runtime/agents/providers.ts", 3],
  ["src/core/runtime/agents/runner.ts", 5],
  ["src/core/runtime/llm.ts", 12],
  ["src/core/runtime/mcp/bridge.ts", 10],
  ["src/core/runtime/mcp/protocol.ts", 14],
  ["src/core/selection/quick.ts", 3],
  ["src/core/selection/quickcard.ts", 2],
  ["src/core/selection/reader-hooks.ts", 15],
  ["src/core/selection/region-select.ts", 4],
  ["src/core/sessions/sessions.ts", 14],
  ["src/core/sessions/store.ts", 6],
  ["src/shared/protocol.ts", 1],
  ["src/web/api.ts", 4],
  ["src/web/chat.tsx", 9],
  ["src/web/components.tsx", 30],
  ["src/web/components/Composer.tsx", 1],
  ["src/web/components/tool-meta.ts", 7],
  ["src/web/mermaid.ts", 5],
  ["src/web/quick.tsx", 5],
  ["src/web/session-hooks.ts", 15],
  ["src/web/settings.tsx", 22],
  ["src/web/settings/ReadingSection.tsx", 4],
  ["src/web/settings/WorkspaceSection.tsx", 3],
  ["src/web/settings/controls.tsx", 4],
]);

// 已收口到 <Dropdown> / <Menu> 原语的入口文件，禁止原生 <select> / <details> 回流
const NO_NATIVE_MENU_FILES = new Set([
  path.join("src", "web", "chat.tsx"),
  path.join("src", "web", "quick.tsx"),
]);
const NATIVE_MENU_TAGS = new Set(["select", "details"]);
const GLOBAL_ALERT_OBJECTS = new Set(["window", "globalThis"]);

/** 解包括号表达式，便于识别 (alert)() 或 (window).alert() 等写法 */
function unwrapParens(expr) {
  let cur = expr;
  while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur;
}

/**
 * 基于 TypeScript AST 检查 UI 原语回流：
 * - 拦截裸 alert()、window.alert()、globalThis.alert() 及可选链变体；
 * - 当 checkNativeMenu 为 true 时，拦截 JSX 原生 <select> / <details> 元素。
 */
export function checkUiPrimitives(file, code, checkNativeMenu = false) {
  const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind);
  const violations = [];

  function lineOf(node) {
    return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  }

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = unwrapParens(node.expression);
      const isBareAlert = ts.isIdentifier(callee) && callee.text === "alert";
      const isGlobalAlert =
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "alert" &&
        ts.isIdentifier(unwrapParens(callee.expression)) &&
        GLOBAL_ALERT_OBJECTS.has(unwrapParens(callee.expression).text);
      if (isBareAlert || isGlobalAlert) {
        violations.push(
          `[ui-primitive] ${file}:${lineOf(node)} 禁止使用 alert()，请改用 useNotice / <Notice> / <Toast>`,
        );
      }
    } else if (
      checkNativeMenu &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      NATIVE_MENU_TAGS.has(node.tagName.text)
    ) {
      violations.push(
        `[ui-primitive] ${file}:${lineOf(node)} 禁止原生 <${node.tagName.text}>，请改用 <Dropdown> 或 <Menu>`,
      );
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return violations;
}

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

function runCli() {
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

  // 2. docs/ 过程性文档命名检查 + 已退役标识检查 + Markdown 相对死链检查
  const mdFiles = ["AGENTS.md", "CODING_STANDARDS.md", "README.md", "GLOSSARY.md"];
  for (const rel of walk("docs")) {
    if (path.extname(rel) !== ".md") continue;
    mdFiles.push(rel);
    const base = path.basename(rel);
    if (PROCESS_DOC_PATTERN.test(base)) {
      errors.push(`[process-doc] ${rel} 疑似过程性文档，请改放 GitHub Issues`);
    }
  }
  const adrPrefix = path.join("docs", "adr") + path.sep;
  for (const dir of ["src", "addon", "docs"]) {
    for (const rel of walk(dir)) {
      if (rel.startsWith(adrPrefix)) continue;
      const ext = path.extname(rel);
      if (!TEXT_EXTS.has(ext) && ext !== ".md") continue;
      const lines = readFileSync(path.join(ROOT, rel), "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        RETIRED_PATTERN.lastIndex = 0;
        const match = RETIRED_PATTERN.exec(lines[i]);
        if (match) {
          errors.push(`[retired] ${rel}:${i + 1} 命中已退役标识 "${match[0]}"`);
        }
      }
    }
  }
  for (const rel of mdFiles) {
    const full = path.join(ROOT, rel);
    if (!existsSync(full)) continue;
    const baseDir = path.dirname(full);
    const lines = readFileSync(full, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      MARKDOWN_LINK_PATTERN.lastIndex = 0;
      let match = MARKDOWN_LINK_PATTERN.exec(lines[i]);
      while (match) {
        const rawTarget = match[1];
        if (!/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(rawTarget)) {
          const resolved = path.resolve(baseDir, rawTarget);
          if (!existsSync(resolved)) {
            errors.push(`[dead-link] ${rel}:${i + 1} 链接目标不存在: "${rawTarget}"`);
          }
        }
        match = MARKDOWN_LINK_PATTERN.exec(lines[i]);
      }
    }
  }

  // 3. 只统计类型节点，未列入基线的文件上限为 0
  for (const rel of walk("src")) {
    if (!/\.tsx?$/.test(rel)) continue;
    const file = rel.split(path.sep).join("/");
    const maxCount = ANY_RATCHET.get(file) ?? 0;
    const source = ts.createSourceFile(
      file,
      readFileSync(path.join(ROOT, rel), "utf8"),
      ts.ScriptTarget.Latest,
    );
    let count = 0;
    function visit(node) {
      if (node.kind === ts.SyntaxKind.AnyKeyword) count++;
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (count > maxCount) {
      errors.push(`[any-ratchet] ${file} 显式 any 数量 ${count} 超过上限 ${maxCount}`);
    } else if (count < maxCount) {
      console.log(`[any-ratchet] ${file} 已降至 ${count}/${maxCount}，请下调上限`);
    }
  }

  // 4. UI 原语回流拦截（TypeScript AST 检查）
  for (const rel of walk(path.join("src", "web"))) {
    const ext = path.extname(rel);
    if (ext !== ".ts" && ext !== ".tsx") continue;
    const file = rel.split(path.sep).join("/");
    const code = readFileSync(path.join(ROOT, rel), "utf8");
    errors.push(...checkUiPrimitives(file, code, NO_NATIVE_MENU_FILES.has(rel)));
  }

  if (errors.length > 0) {
    console.error("Standards check failed:");
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  console.log("Standards check passed.");
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runCli();
}
