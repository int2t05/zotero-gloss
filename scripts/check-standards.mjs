/**
 * 仓库机械规范检查脚本：
 * 1. 禁止旧命名空间与品牌硬编码紫色回流；
 * 2. 禁止过程性文档进入 docs/，拦截已退役标识与 Markdown 相对死链；
 * 3. 对 src/、test/、typings/ 与 scripts/ 下的 TypeScript 文件执行显式 any 零上限校验；
 * 4. 禁止 src/web/、src/core/outline/、src/core/selection/ 回流 alert() 系列调用，
 *    并禁止 src/web/ 回流原生 <select> / <details>；
 * 5. 基于 AST 校验 src/ 文件级零循环依赖与模块硬禁边；
 * 6. 基于 AST 校验 ADR-0005 单点写口：禁止在 src/core/annotation/annotate.ts 之外调用 .saveTx() / .erase()；
 * 7. 基于 AST 禁止 test/（含 test/linux/）使用 skip / todo / only 测试标记；
 * 8. 基于 AST 校验 scripts/build.mjs 产出的 addon/content/*.js 同步写入 .gitignore、SKIP_REL_PATHS 与 EXCLUDED_EXACT_PATHS。
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { EXCLUDED_EXACT_PATHS } from "./excluded-paths.mjs";

const ROOT = process.cwd();
const SCAN_DIRS = ["src", "addon", "scripts", "test", "typings"];
const SELF_REL = path.join("scripts", "check-standards.mjs");
const TEXT_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".css", ".html", ".xhtml", ".json"]);
// 跳过构建生成产物与第三方 vendor 目录，避免误报或扫描大体积压缩包
const SKIP_REL_PATHS = new Set([
  path.join("addon", "content", "vendor"),
  path.join("addon", "content", "core.js"),
  path.join("addon", "content", "chat.js"),
  path.join("addon", "content", "settings.js"),
  path.join("addon", "content", "sessions.js"),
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

// 禁止回流 alert() 的目录范围
const NO_ALERT_DIRS = [
  path.join("src", "web"),
  path.join("src", "core", "outline"),
  path.join("src", "core", "selection"),
];

const NATIVE_MENU_TAGS = new Set(["select", "details"]);
const GLOBAL_ALERT_OBJECTS = new Set(["window", "globalThis", "win"]);
const THIS_ALERT_OBJECTS = new Set(["win", "window"]);

// ADR-0005：唯一允许调用批注写口 .saveTx() / .erase() 的实现文件
const ANNOTATION_MUTATION_OWNER = "src/core/annotation/annotate.ts";
const ANNOTATION_MUTATION_METHODS = new Set(["saveTx", "erase"]);

const CORE_DOMAIN_PREFIXES = [
  "src/core/pdf/",
  "src/core/outline/",
  "src/core/annotation/",
  "src/core/selection/",
  "src/core/sessions/",
  "src/core/memory/",
  "src/core/integrations/",
  "src/core/prompts/",
  "src/core/runtime/",
];
const PLATFORM_LEAF_FILES = new Set([
  "src/core/platform/db.ts",
  "src/core/platform/config.ts",
  "src/core/platform/events.ts",
  "src/core/platform/json.ts",
]);
const BOUNDARY_RULES = [
  { matchFrom: (f) => f.startsWith("src/core/"), forbiddenTo: ["src/web/"], label: "core ↛ web" },
  {
    matchFrom: (f) => f.startsWith("src/core/pdf/"),
    forbiddenTo: [
      "src/core/annotation/",
      "src/core/outline/",
      "src/core/sessions/",
      "src/core/memory/",
    ],
    label: "pdf ↛ annotation/outline/sessions/memory",
  },
  {
    matchFrom: (f) => f.startsWith("src/core/outline/"),
    forbiddenTo: ["src/core/annotation/"],
    label: "outline ↛ annotation",
  },
  {
    matchFrom: (f) => f.startsWith("src/core/selection/"),
    forbiddenTo: ["src/core/outline/"],
    label: "selection ↛ outline",
  },
  {
    matchFrom: (f) => f.startsWith("src/core/runtime/"),
    forbiddenTo: ["src/core/sessions/"],
    label: "runtime ↛ sessions",
  },
  {
    matchFrom: (f) => f.startsWith("src/core/memory/"),
    forbiddenTo: [
      "src/core/sessions/",
      "src/web/",
      "src/core/platform/ui/",
      "src/core/outline/ui/",
    ],
    label: "memory ↛ sessions/web/ui",
  },
  {
    matchFrom: (f) => PLATFORM_LEAF_FILES.has(f),
    forbiddenTo: [...CORE_DOMAIN_PREFIXES, "src/web/"],
    label: "platform 叶子 ↛ 业务模块/web",
  },
];

function toPosix(filePath) {
  return filePath.split("\\").join("/");
}

function createTsSource(file, code) {
  const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind);
}

function lineOfNode(source, node) {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function staticValue(expr) {
  const unwrapped = unwrapExpr(expr);
  if (ts.isNumericLiteral(unwrapped)) return Number(unwrapped.text);
  if (unwrapped.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (unwrapped.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (unwrapped.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = staticValue(unwrapped.left);
    const right = staticValue(unwrapped.right);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (ts.isTemplateExpression(unwrapped)) {
    let text = unwrapped.head.text;
    for (const span of unwrapped.templateSpans) {
      const value = staticValue(span.expression);
      if (value === undefined) return undefined;
      text += value + span.literal.text;
    }
    return text;
  }
  return undefined;
}

function staticString(expr) {
  const value = staticValue(expr);
  return typeof value === "string" ? value : null;
}

/** 提取属性访问或静态字符串下标访问的成员名（如 a.saveTx、a?.["saveTx"]、a[`erase`]） */
function getMemberAccess(node) {
  const unwrapped = unwrapExpr(node);
  if (ts.isPropertyAccessExpression(unwrapped)) {
    return { target: unwrapped.expression, name: unwrapped.name.text };
  }
  if (ts.isElementAccessExpression(unwrapped)) {
    const name = staticString(unwrapped.argumentExpression);
    if (name !== null) return { target: unwrapped.expression, name };
  }
  return null;
}

function isAlertTarget(target) {
  const unwrapped = unwrapExpr(target);
  if (ts.isIdentifier(unwrapped) && GLOBAL_ALERT_OBJECTS.has(unwrapped.text)) return true;
  const member = getMemberAccess(unwrapped);
  return (
    member !== null &&
    unwrapExpr(member.target).kind === ts.SyntaxKind.ThisKeyword &&
    THIS_ALERT_OBJECTS.has(member.name)
  );
}

/**
 * 基于 TypeScript AST 检查 UI 原语回流：
 * - 拦截裸 alert()、window.alert()、globalThis.alert()、win.alert()、this.win.alert() 及可选链/括号/静态下标变体；
 * - 当 checkNativeMenu 为 true（默认覆盖 src/web/ 下所有文件）时，拦截 JSX 原生 <select> / <details> 元素。
 */
export function checkUiPrimitives(
  file,
  code,
  checkNativeMenu = toPosix(file).startsWith("src/web/"),
) {
  const normFile = toPosix(file);
  const source = createTsSource(normFile, code);
  const violations = [];

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression);
      const isBareAlert = ts.isIdentifier(callee) && callee.text === "alert";
      const member = getMemberAccess(callee);
      const isGlobalAlert =
        member !== null && member.name === "alert" && isAlertTarget(member.target);
      if (isBareAlert || isGlobalAlert) {
        violations.push(
          `[ui-primitive] ${normFile}:${lineOfNode(source, node)} 禁止使用 alert()，请改用 useNotice / <Notice> / <Toast> 或 showNotice`,
        );
      }
    } else if (
      checkNativeMenu &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      NATIVE_MENU_TAGS.has(node.tagName.text)
    ) {
      violations.push(
        `[ui-primitive] ${normFile}:${lineOfNode(source, node)} 禁止原生 <${node.tagName.text}>，请改用 <Dropdown> 或 <Menu>`,
      );
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return violations;
}

const TEST_SKIP_RECEIVERS = new Set(["test", "it", "describe", "suite", "t"]);
const TEST_OPTION_CALLEES = new Set(["test", "it", "describe", "suite"]);
const TEST_SKIP_KEYS = new Set(["skip", "todo"]);
const TEST_CHAIN_WRAPPERS = new Set(["call", "apply", "bind", "only"]);
const NO_TEST_SKIP_HINT = "平台专属测试请放到 test/linux/ 并由 npm run test:linux 执行";

function unwrapExpr(expr) {
  let cur = expr;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isNonNullExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function propNameText(name) {
  if (ts.isComputedPropertyName(name)) {
    return staticString(name.expression);
  }
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  return null;
}

/** 剥离 .call / .apply / .bind / .only 包装，提取内层 test/it/describe/suite/t 的 skip/todo 成员访问及测试入口的 only */
function findTestSkipAccess(callee) {
  let cur = getMemberAccess(callee);
  while (cur !== null && TEST_CHAIN_WRAPPERS.has(cur.name)) {
    const target = unwrapExpr(cur.target);
    if (cur.name === "only" && ts.isIdentifier(target) && TEST_OPTION_CALLEES.has(target.text)) {
      return { receiver: target.text, key: cur.name };
    }
    cur = getMemberAccess(target);
  }
  if (cur === null || !TEST_SKIP_KEYS.has(cur.name)) return null;
  const receiver = unwrapExpr(cur.target);
  if (ts.isIdentifier(receiver) && TEST_SKIP_RECEIVERS.has(receiver.text)) {
    return { receiver: receiver.text, key: cur.name };
  }
  return null;
}

/**
 * 基于 TypeScript AST 禁止测试代码出现 skip / todo / only：
 * - 拦截 test/it/describe/suite/t 的 .skip() / .todo() 及 test/it/describe/suite 的 .only()（含括号、可选链、静态下标及 .call/.apply/.bind/.only 链式调用）；
 * - 拦截 test/it/describe/suite 及其 .only 变体选项对象（含括号、as/satisfies 断言及计算属性键）中的 skip / todo / only 属性。
 */
export function checkNoTestSkips(file, code) {
  const normFile = toPosix(file);
  const source = createTsSource(normFile, code);
  const violations = [];

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression);
      const skipAccess = findTestSkipAccess(callee);
      if (skipAccess?.key === "only") {
        violations.push(
          `[no-test-only] ${normFile}:${lineOfNode(source, node)} 禁止聚焦测试 ${skipAccess.receiver}.only()`,
        );
      } else if (skipAccess !== null) {
        violations.push(
          `[no-test-skip] ${normFile}:${lineOfNode(source, node)} 禁止使用 ${skipAccess.receiver}.${skipAccess.key}()，${NO_TEST_SKIP_HINT}`,
        );
      }
      const member = getMemberAccess(callee);
      const memberTarget = member !== null ? unwrapExpr(member.target) : null;
      const isDirectTestCall = ts.isIdentifier(callee) && TEST_OPTION_CALLEES.has(callee.text);
      const isOnlyTestCall =
        member !== null &&
        member.name === "only" &&
        memberTarget !== null &&
        ts.isIdentifier(memberTarget) &&
        TEST_OPTION_CALLEES.has(memberTarget.text);
      if (isDirectTestCall || isOnlyTestCall) {
        for (const rawArg of node.arguments) {
          const arg = unwrapExpr(rawArg);
          if (!ts.isObjectLiteralExpression(arg)) continue;
          for (const prop of arg.properties) {
            if (
              !(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) ||
              !prop.name
            ) {
              continue;
            }
            const key = propNameText(prop.name);
            if (key === "only") {
              violations.push(
                `[no-test-only] ${normFile}:${lineOfNode(source, prop)} 禁止在测试选项中使用 only`,
              );
            } else if (key !== null && TEST_SKIP_KEYS.has(key)) {
              violations.push(
                `[no-test-skip] ${normFile}:${lineOfNode(source, prop)} 禁止在测试选项中使用 ${key}，${NO_TEST_SKIP_HINT}`,
              );
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return violations;
}

// bind 只返回函数。仅当其结果被调用时才继续追溯写口。
function invokedMember(expr) {
  const callee = unwrapExpr(expr);
  if (ts.isCallExpression(callee)) {
    const binding = getMemberAccess(callee.expression);
    // bind.call / bind.apply 的首参才是被绑定的函数。
    if (
      (binding?.name === "call" || binding?.name === "apply") &&
      getMemberAccess(binding.target)?.name === "bind" &&
      callee.arguments[0]
    ) {
      return invokedMember(callee.arguments[0]);
    }
    return binding?.name === "bind" ? invokedMember(binding.target) : null;
  }
  const member = getMemberAccess(callee);
  if (member?.name === "call" || member?.name === "apply") return invokedMember(member.target);
  return member;
}

/**
 * 基于 TypeScript AST 检查 ADR-0005 单点写口：
 * 禁止在 src/core/annotation/annotate.ts 之外调用 .saveTx() / .erase()（含括号、可选链与静态下标变体）。
 */
export function checkAnnotationMutations(file, code) {
  const normFile = toPosix(file);
  if (normFile === ANNOTATION_MUTATION_OWNER) return [];
  const source = createTsSource(normFile, code);
  const violations = [];

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const member = invokedMember(node.expression);
      if (member !== null && ANNOTATION_MUTATION_METHODS.has(member.name)) {
        violations.push(
          `[adr-0005] ${normFile}:${lineOfNode(source, node)} 禁止在 ${ANNOTATION_MUTATION_OWNER} 之外调用 .${member.name}()`,
        );
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return violations;
}

// 允许动态 import() 模板前缀清单：测试替身由 esbuild 在内存中生成，无对应磁盘文件声明。
const ALLOWED_DYNAMIC_TEST_IMPORT_PREFIXES = ["data:text/javascript;base64,"];

function isAllowedDynamicTestImport(arg) {
  return (
    ts.isTemplateExpression(arg) &&
    ALLOWED_DYNAMIC_TEST_IMPORT_PREFIXES.some((prefix) => arg.head.text.startsWith(prefix))
  );
}

export function checkTestImports(file, code) {
  const source = createTsSource(file, code);
  const violations = [];
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      !ts.isStringLiteralLike(node.arguments[0]) &&
      !isAllowedDynamicTestImport(node.arguments[0])
    ) {
      violations.push(
        `[test-import] ${file}:${lineOfNode(source, node)} 测试动态导入须直接使用字符串字面量以保留类型检查`,
      );
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return violations;
}

function resolveRelativeImport(fromFile, specifier, fileSet) {
  if (!specifier.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  const candidates = [
    ...(base.endsWith(".js") ? [base.slice(0, -3) + ".ts", base.slice(0, -3) + ".tsx"] : []),
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ];
  for (const cand of candidates) {
    if (fileSet.has(cand)) return cand;
  }
  return null;
}

function extractRelativeImports(file, code, fileSet) {
  const source = createTsSource(file, code);
  const refs = [];

  function record(specifier, node) {
    const target = resolveRelativeImport(file, specifier, fileSet);
    if (target) refs.push({ to: target, line: lineOfNode(source, node) });
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      record(node.moduleSpecifier.text, node);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier.text, node);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      record(node.moduleReference.expression.text, node);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      const spec = staticString(node.arguments[0]);
      if (spec !== null) record(spec, node);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const spec = staticString(node.argument.literal);
      if (spec !== null) record(spec, node);
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return refs;
}

/** 将环节点序列按字典序最小旋转归一化，避免同一环因入口不同重复上报 */
function canonicalCycleKey(cycleNodes) {
  let best = cycleNodes.join(" -> ");
  for (let i = 1; i < cycleNodes.length; i++) {
    const rotated = [...cycleNodes.slice(i), ...cycleNodes.slice(0, i)].join(" -> ");
    if (rotated < best) best = rotated;
  }
  return best;
}

/**
 * 基于 TypeScript AST 检查 src/ 内文件级循环依赖与硬禁边（含值导入、re-export、动态 import() 与 import() 类型引用）。
 * @param {Map<string, string>} files key 为相对路径，value 为源码文本
 */
export function checkBoundaries(files) {
  const normalizedFiles = new Map();
  for (const [file, code] of files.entries()) {
    normalizedFiles.set(toPosix(file), code);
  }
  const fileSet = new Set(normalizedFiles.keys());
  const sortedFiles = [...normalizedFiles.keys()].sort();
  const adj = new Map();
  const violations = [];

  for (const file of sortedFiles) {
    const refs = extractRelativeImports(file, normalizedFiles.get(file), fileSet);
    const targets = new Set();
    for (const ref of refs) {
      targets.add(ref.to);
      for (const rule of BOUNDARY_RULES) {
        if (rule.matchFrom(file) && rule.forbiddenTo.some((prefix) => ref.to.startsWith(prefix))) {
          violations.push(
            `[boundary] ${file}:${ref.line} -> ${ref.to} 违反架构禁边（${rule.label}）`,
          );
        }
      }
    }
    adj.set(file, [...targets].sort());
  }

  // 三色 DFS 检测全部文件级循环依赖
  const color = new Map(); // 0/未设置=未访问, 1=栈中, 2=已完成
  const stack = [];
  const stackIndex = new Map();
  const seenCycles = new Set();

  function dfs(u) {
    color.set(u, 1);
    stackIndex.set(u, stack.length);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const state = color.get(v) ?? 0;
      if (state === 1) {
        const idx = stackIndex.get(v);
        const cycleNodes = stack.slice(idx);
        const key = canonicalCycleKey(cycleNodes);
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          violations.push(`[cycle] 检测到循环依赖: ${[...cycleNodes, v].join(" -> ")}`);
        }
      } else if (state === 0) {
        dfs(v);
      }
    }
    stack.pop();
    stackIndex.delete(u);
    color.set(u, 2);
  }

  for (const file of sortedFiles) {
    if ((color.get(file) ?? 0) === 0) dfs(file);
  }

  return violations;
}

function findObjectProperty(obj, key) {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && propNameText(prop.name) === key) {
      return unwrapExpr(prop.initializer);
    }
  }
  return null;
}

function isPathJoinCall(expr) {
  const member = getMemberAccess(expr);
  if (member === null || member.name !== "join") return false;
  const target = unwrapExpr(member.target);
  return ts.isIdentifier(target) && target.text === "path";
}

function contentJoinFileName(expr) {
  const unwrapped = unwrapExpr(expr);
  if (!ts.isCallExpression(unwrapped) || !isPathJoinCall(unwrapped.expression)) return null;
  if (unwrapped.arguments.length !== 2) return null;
  const first = unwrapExpr(unwrapped.arguments[0]);
  const second = staticString(unwrapped.arguments[1]);
  if (ts.isIdentifier(first) && first.text === "content" && second !== null) {
    return path.posix.normalize(toPosix(second)).replace(/^\.\//, "");
  }
  return null;
}

function collectEsbuildImports(source) {
  const directBuildNames = new Set();
  const esbuildNamespaces = new Set();
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== "esbuild") {
      continue;
    }
    const clause = stmt.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) esbuildNamespaces.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      esbuildNamespaces.add(bindings.name.text);
    } else if (ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        if (el.isTypeOnly) continue;
        const imported = el.propertyName ? el.propertyName.text : el.name.text;
        if (imported === "build") directBuildNames.add(el.name.text);
      }
    }
  }
  return { directBuildNames, esbuildNamespaces };
}

function isEsbuildBuildCall(callee, { directBuildNames, esbuildNamespaces }) {
  if (ts.isIdentifier(callee)) return directBuildNames.has(callee.text);
  const member = getMemberAccess(callee);
  if (member?.name !== "build") return false;
  const target = unwrapExpr(member.target);
  return ts.isIdentifier(target) && esbuildNamespaces.has(target.text);
}

function extractContentBundlePaths(buildCode) {
  const source = ts.createSourceFile(
    "scripts/build.mjs",
    buildCode,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const esbuildImports = collectEsbuildImports(source);
  const bundles = new Set();
  const errors = [];

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression);
      if (isEsbuildBuildCall(callee, esbuildImports)) {
        const found = [];
        const opts = node.arguments.length === 1 ? unwrapExpr(node.arguments[0]) : null;
        if (opts !== null && ts.isObjectLiteralExpression(opts)) {
          const outfile = findObjectProperty(opts, "outfile");
          if (outfile !== null) {
            const fileName = contentJoinFileName(outfile);
            if (fileName?.endsWith(".js")) {
              found.push(`addon/content/${fileName}`);
            }
          }
          const outdir = findObjectProperty(opts, "outdir");
          const entryPoints = findObjectProperty(opts, "entryPoints");
          if (
            outdir !== null &&
            ts.isIdentifier(outdir) &&
            outdir.text === "content" &&
            entryPoints !== null &&
            ts.isObjectLiteralExpression(entryPoints)
          ) {
            for (const prop of entryPoints.properties) {
              if (!(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))) {
                continue;
              }
              const key = propNameText(prop.name);
              if (key !== null) found.push(`addon/content/${key}.js`);
            }
          }
        }
        if (found.length === 0) {
          errors.push(
            `[bundle-exclude] scripts/build.mjs:${lineOfNode(source, node)} 未能解析出任何 addon/content/ JS 构建产物`,
          );
        } else {
          for (const item of found) bundles.add(item);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return { bundles: [...bundles].sort(), errors };
}

/**
 * 校验 scripts/build.mjs 产出的每个 addon/content/*.js 包同时出现在
 * .gitignore、SKIP_REL_PATHS 与 scripts/excluded-paths.mjs 的 EXCLUDED_EXACT_PATHS 中。
 */
export function checkBundleExclusions({ buildCode, gitignore, skipRelPaths, excludedExactPaths }) {
  const { bundles, errors } = extractContentBundlePaths(buildCode);
  if (errors.length === 0 && bundles.length === 0) {
    return ["[bundle-exclude] scripts/build.mjs 未解析出任何 addon/content/ JS 构建产物"];
  }
  const gitignoreSet = new Set(
    gitignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .map(toPosix),
  );
  const skipSet = new Set([...skipRelPaths].map(toPosix));
  const excludedSet = new Set([...excludedExactPaths].map(toPosix));
  const violations = [...errors];
  for (const bundle of bundles) {
    if (!gitignoreSet.has(bundle)) {
      violations.push(`[bundle-exclude] ${bundle} 未出现在 .gitignore`);
    }
    if (!skipSet.has(bundle)) {
      violations.push(
        `[bundle-exclude] ${bundle} 未出现在 scripts/check-standards.mjs 的 SKIP_REL_PATHS`,
      );
    }
    if (!excludedSet.has(bundle)) {
      violations.push(
        `[bundle-exclude] ${bundle} 未出现在 scripts/excluded-paths.mjs 的 EXCLUDED_EXACT_PATHS`,
      );
    }
  }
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

export function checkExplicitAny(file, code) {
  const normFile = toPosix(file);
  const source = createTsSource(normFile, code);
  let count = 0;
  function visit(node) {
    if (node.kind === ts.SyntaxKind.AnyKeyword) count++;
    ts.forEachChild(node, visit);
  }
  visit(source);
  return count ? [`[explicit-any] ${normFile} 存在 ${count} 处显式 any（上限为 0）`] : [];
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

  // 3. 显式 any 零上限校验（覆盖 src/、test/、typings/ 与 scripts/）
  for (const dir of ["src", "test", "typings", "scripts"]) {
    for (const rel of walk(dir)) {
      if (!/\.(?:tsx?|d\.mts)$/.test(rel)) continue;
      errors.push(...checkExplicitAny(toPosix(rel), readFileSync(path.join(ROOT, rel), "utf8")));
    }
  }

  // 4. UI 原语回流拦截（TypeScript AST 检查）
  for (const dir of NO_ALERT_DIRS) {
    for (const rel of walk(dir)) {
      const ext = path.extname(rel);
      if (ext !== ".ts" && ext !== ".tsx") continue;
      const file = toPosix(rel);
      const code = readFileSync(path.join(ROOT, rel), "utf8");
      errors.push(...checkUiPrimitives(file, code));
    }
  }

  // 5-6. 架构边界、循环依赖与 ADR-0005 单点写口拦截（TypeScript AST 检查）
  const srcFiles = new Map();
  for (const rel of walk("src")) {
    const ext = path.extname(rel);
    if (ext !== ".ts" && ext !== ".tsx") continue;
    const file = toPosix(rel);
    const code = readFileSync(path.join(ROOT, rel), "utf8");
    srcFiles.set(file, code);
    errors.push(...checkAnnotationMutations(file, code));
  }
  errors.push(...checkBoundaries(srcFiles));

  // 7. 禁止测试代码使用 skip / todo / only（覆盖 test/ 及其子目录 test/linux/）
  for (const rel of walk("test")) {
    if (!/\.tsx?$/.test(rel)) continue;
    const file = toPosix(rel);
    const code = readFileSync(path.join(ROOT, rel), "utf8");
    errors.push(...checkNoTestSkips(file, code), ...checkTestImports(file, code));
  }

  // 8. 构建产物排除清单一致性校验（不 import build.mjs，仅做 AST 解析）
  errors.push(
    ...checkBundleExclusions({
      buildCode: readFileSync(path.join(ROOT, "scripts", "build.mjs"), "utf8"),
      gitignore: readFileSync(path.join(ROOT, ".gitignore"), "utf8"),
      skipRelPaths: SKIP_REL_PATHS,
      excludedExactPaths: EXCLUDED_EXACT_PATHS,
    }),
  );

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
