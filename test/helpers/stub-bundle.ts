import path from "node:path";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..", "..");
let importSeq = 0;

export interface StubBundleOptions {
  /** 是否启用 Preact automatic JSX 编译。 */
  jsx?: boolean;
  /** 为每次动态 import 附加递增注释，避免 Node 模块缓存复用。 */
  fresh?: boolean;
  /** stub 模块的 loader，默认 `"js"`。 */
  loader?: "js" | "ts";
  /** 仅对匹配 filter 的模块路径查 stub 表。 */
  filter?: RegExp;
}

/** 通过 esbuild 内存打包目标模块并动态导入，按路径映射表替换宿主/外部依赖。 */
export async function bundleAndImport(
  entry: string,
  stubs: Map<string, string> = new Map(),
  options: StubBundleOptions = {},
) {
  const { jsx = false, fresh = false, loader = "js", filter = /.*/ } = options;
  const res = await esbuild.build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    ...(jsx ? { jsx: "automatic" as const, jsxImportSource: "preact" } : {}),
    plugins: [
      {
        name: "stub-deps",
        setup(build) {
          build.onResolve({ filter }, (args) => {
            if (stubs.has(args.path)) return { path: args.path, namespace: "stub" };
            return null;
          });
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
            const contents = stubs.get(args.path);
            if (contents === undefined) throw new Error(`Missing stub for ${args.path}`);
            return { contents, loader };
          });
        },
      },
    ],
  });
  const first = res.outputFiles[0];
  if (first === undefined) throw new Error("esbuild produced no output file");
  const code = fresh ? `${first.text}\n// nonce:${++importSeq}` : first.text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}
