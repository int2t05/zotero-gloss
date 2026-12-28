import { bundleAndImport } from "./helpers/stub-bundle.ts";
import assert from "node:assert/strict";
import path from "node:path";
import { it } from "node:test";
import * as esbuild from "esbuild";
import { copyMessage } from "../src/web/components/tool-meta.ts";

it("复制 Markdown 原文，跳过推理、图片和工具调用", async () => {
  const copied: string[] = [];
  const writer = {
    async writeText(text: string) {
      copied.push(text);
    },
  };
  await copyMessage(
    {
      content: [
        { type: "text", text: "**A**\n" },
        { type: "thinking", thinking: "secret" },
        { type: "toolCall" },
        { type: "image" },
        { type: "text", text: "  B" },
      ],
    },
    writer,
  );
  await copyMessage({ content: "  user " }, writer);
  assert.deepEqual(copied, ["**A**\n  B", "  user "]);
});

it("剪贴板缺失或无 writeText 方法时抛出清晰的中文错误", async () => {
  const nav = globalThis.navigator;
  const desc = Object.getOwnPropertyDescriptor(nav, "clipboard");
  Object.defineProperty(nav, "clipboard", { value: undefined, configurable: true });
  try {
    await assert.rejects(copyMessage({ content: "hello" }), /剪贴板/);
  } finally {
    if (desc) Object.defineProperty(nav, "clipboard", desc);
    else Reflect.deleteProperty(nav, "clipboard");
  }
  await assert.rejects(
    copyMessage({ content: "hello" }, {} as Pick<Clipboard, "writeText">),
    /剪贴板/,
  );
  await assert.rejects(copyMessage({ content: "hello" }, null), /剪贴板/);
});

it("过程区混合工具调用与多段正文时按消息显示一次复制", async () => {
  const { MessageList } = await bundleAndImport(
    "src/web/components.tsx",
    new Map([
      [
        "preact/jsx-runtime",
        `export const Fragment="fragment";
 export const jsx=(type,props)=>typeof type==="function"?type(props):[props.children].flat(Infinity).join("");
 export const jsxs=jsx;`,
      ],
      [
        "preact/hooks",
        "export const useState=v=>[v===false?true:v],useRef=()=>({}),useEffect=()=>{},useLayoutEffect=()=>{};",
      ],
      ["./ui", "export const Button=p=>p.children,Icon=()=>'',Notice=()=>'';"],
      ["./markdown", "export const Markdown=p=>p.text;"],
      ["./components/Composer", "export const Composer=()=>null;"],
    ]),
    { jsx: true },
  );
  const output = MessageList({
    messages: [
      {
        role: "assistant",
        content: [
          { type: "text", text: "第一段" },
          { type: "toolCall", id: "a", name: "search", arguments: {} },
          { type: "text", text: "第二段" },
        ],
      },
    ],
    streaming: null,
    pendingTools: [],
    isStreaming: false,
  });
  assert.match(output, /第一段.*第二段复制/);
  assert.equal(output.split("复制").length, 2);
});

interface TestVNode {
  type: ((props: Record<string, unknown>) => unknown) | string;
  props: Record<string, unknown>;
}

function isVNode(value: unknown): value is TestVNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "props" in value &&
    typeof (value as TestVNode).props === "object"
  );
}

function expandVNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expandVNode);
  if (!isVNode(node)) return node;
  if (typeof node.type === "function") return expandVNode(node.type(node.props));
  return {
    type: node.type,
    props: { ...node.props, children: expandVNode(node.props["children"]) },
  };
}

function findAll(
  node: unknown,
  match: (v: TestVNode) => boolean,
  out: TestVNode[] = [],
): TestVNode[] {
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, match, out);
    return out;
  }
  if (!isVNode(node)) return out;
  if (match(node)) out.push(node);
  findAll(node.props["children"], match, out);
  return out;
}

function textContent(node: unknown): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (isVNode(node)) return textContent(node.props["children"]);
  return "";
}

let messageListHarnessSeq = 0;

async function loadMessageListHarness() {
  const root = path.resolve(import.meta.dirname, "..");
  const stubs = new Map<string, string>([
    [
      "preact/jsx-runtime",
      `export const Fragment = (p) => p.children;
       export const jsx = (type, props) => ({ type, props: props ?? {} });
       export const jsxs = jsx;`,
    ],
    [
      "preact/hooks",
      `const state = [];
       let idx = 0;
       export const __reset = () => { idx = 0; };
       export const useState = (init) => {
         const i = idx++;
         if (!(i in state)) state[i] = typeof init === "function" ? init() : init;
         return [state[i], (v) => { state[i] = typeof v === "function" ? v(state[i]) : v; }];
       };
       export const useRef = (init) => ({ current: init });
       export const useEffect = () => {};
       export const useLayoutEffect = () => {};`,
    ],
    [
      "./ui",
      `export const Button = (p) => ({ type: "button", props: { class: "gl-btn-" + (p.variant ?? "secondary"), disabled: p.disabled, onClick: p.onClick, children: p.children } });
       export const Icon = () => null;
       export const Notice = (p) => ({ type: "div", props: { class: ["gl-notice", "gl-notice-" + (p.tone ?? "info"), p.class].filter(Boolean).join(" "), role: p.tone === "error" ? "alert" : "status", children: p.children } });`,
    ],
    ["./markdown", "export const Markdown = (p) => p.text;"],
    ["./components/Composer", "export const Composer = () => null;"],
  ]);
  const res = await esbuild.build({
    stdin: {
      contents: `
        export { MessageList } from "./src/web/components.tsx";
        export { __reset } from "preact/hooks";
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    jsx: "automatic",
    jsxImportSource: "preact",
    plugins: [
      {
        name: "stub-message-list-test",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) =>
            stubs.has(args.path) ? { path: args.path, namespace: "stub" } : null,
          );
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
            const contents = stubs.get(args.path);
            if (contents === undefined) throw new Error(`Missing stub for ${args.path}`);
            return { contents, loader: "js" };
          });
        },
      },
    ],
  });
  const first = res.outputFiles[0];
  assert.ok(first !== undefined);
  const code = `${first.text}\n// nonce:${++messageListHarnessSeq}`;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`) as Promise<{
    MessageList: (props: Record<string, unknown>) => unknown;
    __reset: () => void;
  }>;
}

it("撤销确认区位于 .message-actions 内独立提示容器中，与操作按钮分行", async () => {
  const { MessageList, __reset } = await loadMessageListHarness();
  const message = { role: "user", content: "短问题" };
  const undone: unknown[] = [];
  const render = () => {
    __reset();
    return expandVNode(
      MessageList({
        messages: [message],
        streaming: null,
        pendingTools: [],
        isStreaming: false,
        onUndo: async (m: unknown) => {
          undone.push(m);
        },
      }),
    );
  };

  const initial = render();
  const actionsList = findAll(initial, (v) => v.props["class"] === "message-actions");
  assert.equal(actionsList.length, 1);
  const undoBtn = findAll(
    actionsList[0],
    (v) => v.type === "button" && textContent(v) === "撤销",
  )[0];
  assert.ok(undoBtn && typeof undoBtn.props["onClick"] === "function");
  (undoBtn.props["onClick"] as () => void)();

  const confirming = render();
  const confirmingActions = findAll(confirming, (v) => v.props["class"] === "message-actions");
  assert.equal(confirmingActions.length, 1);
  // 确认文案必须独立于操作按钮行，位于 warn 提示容器内
  const notice = findAll(
    confirmingActions[0],
    (v) =>
      typeof v.props["class"] === "string" &&
      v.props["class"].includes("gl-notice-warn") &&
      v.props["class"].includes("message-undo-confirm"),
  )[0];
  assert.ok(notice, "撤销确认应渲染独立的 gl-notice-warn.message-undo-confirm 容器");
  assert.match(textContent(notice), /停止回答并删除此条及后续消息/);
  // 复制按钮保留在独立操作行内，不与确认提示文案同容器
  const actionRow = findAll(
    confirmingActions[0],
    (v) => v.props["class"] === "message-actions-row",
  )[0];
  assert.ok(actionRow, "操作按钮应位于独立的 .message-actions-row 行内");
  assert.equal(
    findAll(actionRow, (v) => v.type === "button" && textContent(v) === "复制").length,
    1,
  );
  assert.equal(findAll(notice, (v) => v.type === "button" && textContent(v) === "复制").length, 0);
  const noticeButtons = findAll(notice, (v) => v.type === "button");
  assert.deepEqual(
    noticeButtons.map((b) => textContent(b)),
    ["取消", "确认撤销"],
  );
  // 确认撤销与取消位于独立的按钮行容器内，不与长提示文案挤在同一行
  const btnRow = findAll(notice, (v) => v.props["class"] === "message-undo-buttons")[0];
  assert.ok(btnRow, "确认撤销与取消按钮应位于独立的 .message-undo-buttons 行内");
  assert.deepEqual(
    findAll(btnRow, (v) => v.type === "button").map((b) => textContent(b)),
    ["取消", "确认撤销"],
  );
  // 仍满足 .message-actions button 可定位到确认撤销
  const allActionButtons = findAll(confirmingActions[0], (v) => v.type === "button");
  const confirmBtn = allActionButtons.find((b) => textContent(b) === "确认撤销");
  assert.ok(confirmBtn && typeof confirmBtn.props["onClick"] === "function");
  await (confirmBtn.props["onClick"] as () => Promise<void>)();
  assert.deepEqual(undone, [message]);
});

it("纯图片用户消息进入撤销确认态且无文本无撤销回调时不渲染空操作行", async () => {
  const imageMsg = {
    role: "user",
    content: [{ type: "image", data: "x", mimeType: "image/png" }],
  };
  const withUndo = await loadMessageListHarness();
  const renderWithUndo = () => {
    withUndo.__reset();
    return expandVNode(
      withUndo.MessageList({
        messages: [imageMsg],
        streaming: null,
        pendingTools: [],
        isStreaming: false,
        onUndo: async () => {},
      }),
    );
  };
  const initialActions = findAll(renderWithUndo(), (v) => v.props["class"] === "message-actions");
  assert.equal(
    findAll(initialActions[0], (v) => v.props["class"] === "message-actions-row").length,
    1,
  );
  const undoBtn = findAll(
    initialActions[0],
    (v) => v.type === "button" && textContent(v) === "撤销",
  )[0];
  assert.ok(undoBtn && typeof undoBtn.props["onClick"] === "function");
  (undoBtn.props["onClick"] as () => void)();
  const confirmingActions = findAll(
    renderWithUndo(),
    (v) => v.props["class"] === "message-actions",
  );
  assert.equal(
    findAll(confirmingActions[0], (v) => v.props["class"] === "message-actions-row").length,
    0,
  );
  assert.equal(
    findAll(
      confirmingActions[0],
      (v) =>
        typeof v.props["class"] === "string" && v.props["class"].includes("message-undo-confirm"),
    ).length,
    1,
  );

  const withoutUndo = await loadMessageListHarness();
  withoutUndo.__reset();
  const plain = expandVNode(
    withoutUndo.MessageList({
      messages: [imageMsg],
      streaming: null,
      pendingTools: [],
      isStreaming: false,
    }),
  );
  const plainActions = findAll(plain, (v) => v.props["class"] === "message-actions");
  assert.equal(
    findAll(plainActions[0], (v) => v.props["class"] === "message-actions-row").length,
    0,
  );
});
