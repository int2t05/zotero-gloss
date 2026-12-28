import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkAnnotationMutations,
  checkBoundaries,
  checkBundleExclusions,
  checkExplicitAny,
  checkNoTestSkips,
  checkTestImports,
  checkUiPrimitives,
} from "../scripts/check-standards.mjs";

describe("checkUiPrimitives (AST)", () => {
  it("detects bare, window, globalThis, win, this.win, and optional-chaining alert() calls", () => {
    const cases = [
      'alert("x");',
      'window.alert("x");',
      'globalThis.alert("x");',
      'window?.alert?.("x");',
      'globalThis?.alert("x");',
      'win.alert("x");',
      'this.win.alert("x");',
      'this.win?.alert("x");',
      '(this.win).alert("x");',
    ];
    for (const code of cases) {
      const errors = checkUiPrimitives("src/core/outline/ui/foo.ts", code, false);
      assert.equal(errors.length, 1, `expected violation for: ${code}`);
      assert.match(errors[0] ?? "", /alert\(\)/);
    }
  });

  it("ignores alert() inside comments, strings, templates, and non-global methods", () => {
    const code = [
      '// alert("x")',
      '/* window.alert("x") */',
      "const s = \"alert('x')\";",
      "const t = `window.alert('x')`;",
      'obj.alert("x");',
      'const msg = "globalThis.alert()";',
    ].join("\n");
    assert.deepEqual(checkUiPrimitives("src/web/foo.ts", code, false), []);
  });

  it("detects native <select> and <details> including multi-line JSX when restricted", () => {
    const selectBlock = "<select>\n  <option>a</option>\n</select>";
    const selectSelfClosing = '<select\n  class="foo"\n/>';
    const detailsOpen = "<details open>\n  <summary>s</summary>\n</details>";

    const r1 = checkUiPrimitives("src/web/chat.tsx", selectBlock, true);
    assert.equal(r1.length, 1);
    assert.match(r1[0] ?? "", /<select>/);

    const r2 = checkUiPrimitives("src/web/quick.tsx", selectSelfClosing, true);
    assert.equal(r2.length, 1);
    assert.match(r2[0] ?? "", /<select>/);

    const r3 = checkUiPrimitives("src/web/chat.tsx", detailsOpen, true);
    assert.equal(r3.length, 1);
    assert.match(r3[0] ?? "", /<details>/);

    // 未显式传第三个参数时，src/web/ 下任意 .tsx 均默认拦截原生菜单标签
    const r4 = checkUiPrimitives("src/web/settings.tsx", selectBlock);
    assert.equal(r4.length, 1);
    assert.match(r4[0] ?? "", /<select>/);

    const r5 = checkUiPrimitives("src/web/settings/ModelsSection.tsx", detailsOpen);
    assert.equal(r5.length, 1);
    assert.match(r5[0] ?? "", /<details>/);
  });

  it("ignores native menu tags in strings, templates, comments, capitalized components, and unrestricted files", () => {
    const code = [
      "// <select><details>",
      "/* <select\n  open\n/> */",
      'const s = "<select></select>";',
      "const t = `<select>`;",
      "const d = `<details open>`;",
      "export const view = () => (",
      "  <div>",
      "    <Select />",
      "    <Details>ok</Details>",
      "  </div>",
      ");",
    ].join("\n");
    assert.deepEqual(checkUiPrimitives("src/web/chat.tsx", code, true), []);

    const unrestricted = "<select><option>a</option></select><details open></details>";
    assert.deepEqual(checkUiPrimitives("src/web/settings.tsx", unrestricted, false), []);
    assert.deepEqual(checkUiPrimitives("src/core/outline/ui/panel.tsx", unrestricted), []);
    assert.deepEqual(checkUiPrimitives("src/web2/legacy.tsx", unrestricted), []);
  });

  it("reports accurate 1-based line numbers for multi-line files", () => {
    const code = [
      "const a = 1;",
      "const b = 2;",
      'window.alert("boom");',
      "<select",
      '  id="x"',
      "/>",
    ].join("\n");
    const errors = checkUiPrimitives("src/web/chat.tsx", code, true);
    assert.equal(errors.length, 2);
    assert.match(errors[0] ?? "", /src\/web\/chat\.tsx:3\b/);
    assert.match(errors[1] ?? "", /src\/web\/chat\.tsx:4\b/);
  });
});

describe("checkAnnotationMutations (AST)", () => {
  it("allows .saveTx() and .erase() only inside src/core/annotation/annotate.ts", () => {
    assert.deepEqual(
      checkAnnotationMutations("src/core/annotation/annotate.ts", "ann.saveTx(); ann.erase();"),
      [],
    );
    const bad = [
      "ann.saveTx();",
      "ann?.saveTx();",
      "(ann?.saveTx)?.();",
      "ann.erase();",
      "this.item?.erase();",
    ];
    for (const code of bad) {
      const errors = checkAnnotationMutations("src/core/outline/outline.ts", code);
      assert.equal(errors.length, 1, `expected ADR-0005 violation for: ${code}`);
      assert.match(errors[0] ?? "", /adr-0005/);
    }
  });

  it("ignores .saveTx() / .erase() inside comments and strings", () => {
    const code = '// ann.saveTx()\nconst s = "item.erase()";\nconst fn = saveTx();';
    assert.deepEqual(checkAnnotationMutations("src/core/pdf/paper.ts", code), []);
  });
});

describe("checkBoundaries (AST)", () => {
  it("accepts acyclic allowed dependencies including index resolution", () => {
    const files = new Map<string, string>([
      ["src/shared/error-message.ts", "export const errorMessage = String;"],
      ["src/core/pdf/text.ts", "export const charsText = () => '';"],
      ["src/core/platform/ui/index.ts", "export const ui = 1;"],
      [
        "src/core/outline/outline.ts",
        [
          'import { charsText } from "../pdf/text";',
          'import { errorMessage } from "../../shared/error-message";',
          'import { ui } from "../platform/ui";',
          "export const out = [charsText, errorMessage, ui];",
        ].join("\n"),
      ],
    ]);
    assert.deepEqual(checkBoundaries(files), []);
  });

  it("catches static bracket and template-literal bypasses for alert and annotation mutations", () => {
    const alertCode = [
      'win["alert"]("x");',
      'this["win"]?.["alert"]("y");',
      'globalThis[`alert`]("z");',
    ].join("\n");
    const alertErrors = checkUiPrimitives("src/core/outline/ui/index.ts", alertCode);
    assert.equal(alertErrors.length, 3);
    assert.match(alertErrors[0] ?? "", /:1 /);
    assert.match(alertErrors[1] ?? "", /:2 /);
    assert.match(alertErrors[2] ?? "", /:3 /);

    const mutCode = ['ann["saveTx"]();', "ann?.[`erase`]();"].join("\n");
    const mutErrors = checkAnnotationMutations("src/core/selection/quick.ts", mutCode);
    assert.equal(mutErrors.length, 2);
    assert.match(mutErrors[0] ?? "", /\.saveTx\(\)/);
    assert.match(mutErrors[1] ?? "", /\.erase\(\)/);
  });

  it("detects forbidden edges across static import, re-export, dynamic import(), and import() type", () => {
    const files = new Map<string, string>([
      ["src/web/app.ts", "export const App = 1;"],
      ["src/core/annotation/annotate.ts", "export const save = 1;"],
      ["src/core/outline/outline.ts", "export const out = 1;"],
      ["src/core/outline/ui/index.ts", "export const view = 1;"],
      ["src/core/platform/ui/dom.ts", "export const dom = 1;"],
      ["src/core/sessions/sessions.ts", "export type Session = { id: string };"],
      [
        "src/core/pdf/paper.ts",
        [
          'import { out } from "../outline/outline";',
          'export { save } from "../annotation/annotate";',
          'export const load = () => import("../memory/mem");',
          'export type S = import("../sessions/sessions").Session;',
          "export const loadTpl = () => import(`../outline/outline`);",
        ].join("\n"),
      ],
      [
        "src/core/memory/mem.ts",
        [
          'import { App } from "../../web/app";',
          'import { dom } from "../platform/ui/dom";',
          'import { view } from "../outline/ui/index";',
          "export { App, dom, view };",
        ].join("\n"),
      ],
      ["src/core/runtime/llm.ts", 'import type { Session } from "../sessions/sessions";'],
      ["src/core/selection/quick.ts", 'import { out } from "../outline/outline";'],
      ["src/core/platform/config.ts", 'import { save } from "../annotation/annotate";'],
    ]);
    const errors = checkBoundaries(files);
    assert.ok(errors.some((e) => e.includes("src/core/pdf/paper.ts:1")));
    assert.ok(errors.some((e) => e.includes("src/core/pdf/paper.ts:2")));
    assert.ok(errors.some((e) => e.includes("src/core/pdf/paper.ts:3")));
    assert.ok(errors.some((e) => e.includes("src/core/pdf/paper.ts:4")));
    assert.ok(errors.some((e) => e.includes("src/core/pdf/paper.ts:5")));
    assert.ok(errors.some((e) => e.includes("src/core/memory/mem.ts:1")));
    assert.ok(errors.some((e) => e.includes("src/core/memory/mem.ts:2")));
    assert.ok(errors.some((e) => e.includes("src/core/memory/mem.ts:3")));
    assert.ok(errors.some((e) => e.includes("src/core/runtime/llm.ts:1")));
    assert.ok(errors.some((e) => e.includes("src/core/selection/quick.ts:1")));
    assert.ok(errors.some((e) => e.includes("src/core/platform/config.ts:1")));
  });

  it("detects file-level circular dependencies without duplicate entries", () => {
    const files = new Map<string, string>([
      ["src/core/a.ts", 'import { b } from "./b"; export const a = b;'],
      ["src/core/b.ts", 'import { c } from "./c"; export const b = c;'],
      ["src/core/c.ts", 'import { a } from "./a"; export const c = a;'],
    ]);
    const errors = checkBoundaries(files);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /\[cycle\]/);
    assert.match(errors[0] ?? "", /src\/core\/a\.ts -> src\/core\/b\.ts -> src\/core\/c\.ts/);
  });
});

it("checks explicit any in script declarations", () => {
  const file = "scripts/sample.d.mts";
  assert.match(checkExplicitAny(file, "export type T = any;")[0] ?? "", /explicit-any/);
  assert.deepEqual(checkExplicitAny(file, "export type T = unknown;"), []);
});

describe("checkNoTestSkips (AST)", () => {
  it("rejects focused tests through static member access and call wrappers", () => {
    for (const code of [
      "test.only()",
      "(it?.only)?.()",
      'describe["only"].call(null)',
      'suite["on" + "ly"].apply(null, [])',
      `test[\`on\${"ly"}\`].bind(null)()`,
    ]) {
      const errors = checkNoTestSkips("test/sample.test.ts", code);
      assert.equal(errors.length, 1, code);
      assert.match(errors[0] ?? "", /聚焦测试.*\.only\(\)/);
    }
    const safe = 'obj.only(); "test.only()"; // it.only()';
    assert.deepEqual(checkNoTestSkips("test/sample.test.ts", safe), []);
  });

  it("allows normal tests, CLI flags, and non-test skip properties", () => {
    const code = [
      'it("runs", () => {',
      '  assert.ok(args.includes("--dangerously-skip-permissions"));',
      "  const defaults = { skipBuild: false };",
      "  assert.equal(defaults.skipBuild, false);",
      "});",
      'test("obj", { timeout: 1000 }, () => {});',
    ].join("\n");
    assert.deepEqual(checkNoTestSkips("test/sample.test.ts", code), []);
  });

  it("rejects only option properties including computed and shorthand keys while ignoring plain objects", () => {
    const cases: Array<[string, number]> = [
      ['it("a", { only: true }, () => {});', 1],
      ['test("b", { ["only"]: true }, () => {});', 1],
      ['const only = true;\ndescribe("a", { only }, fn);', 2],
    ];
    for (const [code, line] of cases) {
      const errors = checkNoTestSkips("test/sample.test.ts", code);
      assert.equal(errors.length, 1, code);
      assert.match(
        errors[0] ?? "",
        new RegExp(
          `^\\[no-test-only\\] test/sample\\.test\\.ts:${line} 禁止在测试选项中使用 only$`,
        ),
      );
    }
    assert.deepEqual(
      checkNoTestSkips("test/sample.test.ts", "const cfg = { only: true };\nfoo({ only: true });"),
      [],
    );
  });

  it("rejects .skip/.todo calls, chain wrappers, and skip/todo options including computed keys", () => {
    const code = [
      'it.skip("a", () => {});',
      'test["todo"]("b", () => {});',
      'describe?.skip("c", () => {});',
      't.skip("d");',
      'it("e", { skip: true }, () => {});',
      'test.only("f", { todo: "later" }, () => {});',
      "const skip = true;",
      'test("g", { skip }, () => {});',
      'it.only("h", { ["skip"]: true }, () => {});',
      'test("i", { [`todo`]: true }, () => {});',
      'test.skip.call(null, "j", () => {});',
      'it.skip.apply(null, ["k", () => {}]);',
      'it.skip.bind(null, "l")();',
      'describe.skip.only("m", () => {});',
      'test("n", ({ skip: true }), () => {});',
      'test("o", { skip: true } as const, () => {});',
    ].join("\n");
    const allErrors = checkNoTestSkips("test/sample.test.ts", code);
    const skipErrors = allErrors.filter((error) => error.startsWith("[no-test-skip]"));
    const onlyErrors = allErrors.filter((error) => error.startsWith("[no-test-only]"));
    assert.equal(allErrors.length, 17);
    assert.equal(skipErrors.length, 15);
    assert.equal(onlyErrors.length, 2);
    assert.match(skipErrors[0] ?? "", /:1 /);
    assert.match(skipErrors[1] ?? "", /:2 /);
    assert.match(skipErrors[2] ?? "", /:3 /);
    assert.match(skipErrors[3] ?? "", /:4 /);
    assert.match(skipErrors[4] ?? "", /:5 /);
    assert.match(skipErrors[5] ?? "", /:6 /);
    assert.match(skipErrors[6] ?? "", /:8 /);
    assert.match(skipErrors[7] ?? "", /:9 /);
    assert.match(skipErrors[8] ?? "", /:10 /);
    assert.match(skipErrors[9] ?? "", /:11 /);
    assert.match(skipErrors[10] ?? "", /:12 /);
    assert.match(skipErrors[11] ?? "", /:13 /);
    assert.match(skipErrors[12] ?? "", /:14 /);
    assert.match(skipErrors[13] ?? "", /:15 /);
    assert.match(skipErrors[14] ?? "", /:16 /);
    assert.match(onlyErrors[0] ?? "", /:6 .*test\.only\(\)/);
    assert.match(onlyErrors[1] ?? "", /:9 .*it\.only\(\)/);
  });
});
it("静态表达式穿过断言和调用链，动态属性不猜测", () => {
  const file = "src/core/pdf/a.ts";
  const alerts = checkUiPrimitives(
    file,
    `(window! as Window)[\`al\${"ert"}\`]();
window[key]();`,
  );
  assert.equal(alerts.length, 1);
  assert.match(alerts[0] ?? "", /^\[ui-primitive\] .*a\.ts:1 .*alert/);
  const mutations = checkAnnotationMutations(
    file,
    `(<Fn>ann["save"+"Tx"]).call(ann);
ann.erase!.bind(ann)();
(ann.erase satisfies Fn).apply(ann);
ann[key].call(ann);`,
  );
  assert.equal(mutations.length, 3);
  assert.match(mutations[0] ?? "", /^\[adr-0005\] .*a\.ts:1 .*saveTx/);
  assert.match(mutations[1] ?? "", /^\[adr-0005\] .*a\.ts:2 .*erase/);
  assert.match(mutations[2] ?? "", /^\[adr-0005\] .*a\.ts:3 .*erase/);
  const skips = checkNoTestSkips(
    file,
    `it("a",{["sk"+"ip"]:true},fn);
test[\`to\${"do"}\`]();
test[key]();`,
  );
  assert.equal(skips.length, 2);
  assert.match(skips[0] ?? "", /^\[no-test-skip\] .*a\.ts:1 .* skip/);
  assert.match(skips[1] ?? "", /^\[no-test-skip\] .*a\.ts:2 .*test\.todo/);
});
it("静态动态导入及 .js 映射参与禁边与环检查", () => {
  const files = new Map([
    ["src/core/pdf/a.ts", 'import(("../outline/"+"b.js") as string);'],
    ["src/core/outline/b.tsx", `import(\`../pdf/\${"a"}.js\`);`],
  ]);
  const errors = checkBoundaries(files);
  assert.equal(errors.length, 2);
  assert.ok(
    errors.some((e) => e.startsWith("[boundary] src/core/pdf/a.ts:1 -> src/core/outline/b.tsx ")),
  );
  assert.ok(
    errors.some(
      (e) =>
        e.startsWith("[cycle]") &&
        e.includes("src/core/outline/b.tsx -> src/core/pdf/a.ts -> src/core/outline/b.tsx"),
    ),
  );
  files.set("src/core/pdf/a.ts", `import(\`../outline/\${key}.js\`);`);
  assert.deepEqual(checkBoundaries(files), []);
});

it("测试动态导入必须保留类型检查", () => {
  assert.deepEqual(
    checkTestImports("a.ts", `import(\`data:text/javascript;base64,\${code}\`);`),
    [],
  );
  assert.deepEqual(checkTestImports("a.ts", 'import("./a.mjs");'), []);
  const errors = checkTestImports("a.ts", 'import(path);\nimport("./"+name);');
  assert.equal(errors.length, 2);
  assert.match(errors[0] ?? "", /^\[test-import\] a\.ts:1 /);
  assert.match(errors[1] ?? "", /^\[test-import\] a\.ts:2 /);
});
it("模板插值按字面量解析，数字加法不拼接", () => {
  for (const [literal, suffix] of [
    ["2", "2"],
    ["true", "true"],
    ["false", "false"],
    ["null", "null"],
    ["1+2", "3"],
  ] as const) {
    const target = `src/core/outline/b${suffix}.ts`;
    const files = new Map([
      ["src/core/pdf/a.ts", `import(\`../outline/b\${${literal}}.js\`);`],
      [target, 'import "../pdf/a.js";'],
    ]);
    const errors = checkBoundaries(files);
    assert.equal(errors.length, 2);
    assert.ok(errors.some((e) => e.startsWith(`[boundary] src/core/pdf/a.ts:1 -> ${target} `)));
    assert.ok(errors.some((e) => e.startsWith("[cycle]") && e.includes(target)));
  }
  assert.deepEqual(
    checkBoundaries(
      new Map([
        ["src/core/pdf/a.ts", `import(\`../outline/b\${1+2}.js\`);`],
        ["src/core/outline/b12.ts", 'import "../pdf/a.js";'],
      ]),
    ),
    [],
  );
});
it("单独绑定不写入，调用绑定函数才触发写口", () => {
  const check = (code: string) => checkAnnotationMutations("src/a.ts", code);
  assert.deepEqual(check("const fn=ann.saveTx.bind(ann);"), []);
  assert.equal(check("ann.erase.bind(ann)();").length, 1);
  assert.equal(check("ann.erase.bind(ann).call(null);").length, 1);
  for (const [method, args] of [
    ["call", "ann"],
    ["apply", "[ann]"],
  ] as const) {
    const bound = `ann.erase.bind.${method}(ann.erase, ${args})`;
    assert.deepEqual(check(bound), []);
    assert.equal(check(`${bound}()`).length, 1);
    assert.deepEqual(check(`ann.erase.bind.${method}(ann.read, ${args})()`), []);
    assert.match(check(`ann.read.bind.${method}(ann.saveTx, ${args})()`)[0] ?? "", /saveTx/);
  }
});

describe("checkBundleExclusions (AST)", () => {
  const sampleBuild = [
    'import { build } from "esbuild";',
    'import * as esbuild from "esbuild";',
    "await build({",
    '  entryPoints: [path.join(root, "src/core/platform/index.ts")],',
    '  outfile: path.join(content, "core.js"),',
    "});",
    "await esbuild.build({",
    "  entryPoints: {",
    '    chat: path.join(root, "src/web/chat.tsx"),',
    '    sessions: path.join(root, "src/web/sessions.tsx"),',
    '    settings: path.join(root, "src/web/settings.tsx"),',
    "  },",
    "  outdir: content,",
    "});",
  ].join("\n");
  const allBundles = [
    "addon/content/core.js",
    "addon/content/chat.js",
    "addon/content/sessions.js",
    "addon/content/settings.js",
  ];

  it("passes when every content JS bundle is listed in all three exclusion configs", () => {
    const errors = checkBundleExclusions({
      buildCode: sampleBuild,
      gitignore: ["# comment", ...allBundles, ""].join("\n"),
      skipRelPaths: new Set(allBundles),
      excludedExactPaths: ["package-lock.json", ...allBundles],
    });
    assert.deepEqual(errors, []);
  });

  it("reports missing bundles in .gitignore, SKIP_REL_PATHS, and EXCLUDED_EXACT_PATHS", () => {
    const errors = checkBundleExclusions({
      buildCode: sampleBuild,
      gitignore: "addon/content/core.js\naddon/content/chat.js\naddon/content/settings.js\n",
      skipRelPaths: new Set([
        "addon/content/core.js",
        "addon/content/sessions.js",
        "addon/content/settings.js",
      ]),
      excludedExactPaths: [
        "addon/content/core.js",
        "addon/content/chat.js",
        "addon/content/sessions.js",
      ],
    });
    assert.equal(errors.length, 3);
    assert.ok(
      errors.some((e) => e.includes("addon/content/sessions.js") && e.includes(".gitignore")),
    );
    assert.ok(
      errors.some((e) => e.includes("addon/content/chat.js") && e.includes("SKIP_REL_PATHS")),
    );
    assert.ok(
      errors.some(
        (e) => e.includes("addon/content/settings.js") && e.includes("EXCLUDED_EXACT_PATHS"),
      ),
    );
  });

  it("preserves subdirectory paths in outfile relative to content", () => {
    const nestedBuild =
      'import { build } from "esbuild";\nawait build({ outfile: path.join(content, "sub/extra.js") });';
    const errors = checkBundleExclusions({
      buildCode: nestedBuild,
      gitignore: "",
      skipRelPaths: new Set(),
      excludedExactPaths: [],
    });
    assert.equal(errors.length, 3);
    assert.ok(errors.every((e) => e.includes("addon/content/sub/extra.js")));
  });

  it("matches only imported esbuild build calls and ignores unrelated .build() methods", () => {
    const aliasedAndNoise = [
      'import { build as esbuildBuild } from "esbuild";',
      "const builder = { build(v) { return v; } };",
      "builder.build(unrelated);",
      "await esbuildBuild({",
      '  outfile: path.join(content, "core.js"),',
      "});",
    ].join("\n");
    assert.deepEqual(
      checkBundleExclusions({
        buildCode: aliasedAndNoise,
        gitignore: "addon/content/core.js",
        skipRelPaths: new Set(["addon/content/core.js"]),
        excludedExactPaths: ["addon/content/core.js"],
      }),
      [],
    );

    const unimportedBuild = 'await build({ outfile: path.join(content, "core.js") });';
    const unimportedErrors = checkBundleExclusions({
      buildCode: unimportedBuild,
      gitignore: "addon/content/core.js",
      skipRelPaths: new Set(["addon/content/core.js"]),
      excludedExactPaths: ["addon/content/core.js"],
    });
    assert.equal(unimportedErrors.length, 1);
    assert.match(unimportedErrors[0] ?? "", /未解析出任何 addon\/content\/ JS 构建产物/);
  });

  it("fails closed when no bundles are parsed or an unrecognized build() call is added", () => {
    const emptyErrors = checkBundleExclusions({
      buildCode: "export const empty = true;",
      gitignore: "",
      skipRelPaths: new Set(),
      excludedExactPaths: [],
    });
    assert.equal(emptyErrors.length, 1);
    assert.match(emptyErrors[0] ?? "", /bundle-exclude/);

    const unknownCallErrors = checkBundleExclusions({
      buildCode: `${sampleBuild}\nawait esbuild.build(dynamicConfig);\n`,
      gitignore: allBundles.join("\n"),
      skipRelPaths: new Set(allBundles),
      excludedExactPaths: allBundles,
    });
    assert.equal(unknownCallErrors.length, 1);
    assert.match(unknownCallErrors[0] ?? "", /scripts\/build\.mjs:15/);
  });
});
