import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkUiPrimitives } from "../scripts/check-standards.mjs";

describe("checkUiPrimitives (AST)", () => {
  it("detects bare, window, globalThis, and optional-chaining alert() calls", () => {
    const cases = [
      'alert("x");',
      'window.alert("x");',
      'globalThis.alert("x");',
      'window?.alert?.("x");',
      'globalThis?.alert("x");',
    ];
    for (const code of cases) {
      const errors = checkUiPrimitives("src/web/foo.ts", code, false);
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
