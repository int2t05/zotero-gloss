import assert from "node:assert/strict";
import { it } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

const settings = { localToolsEnabled: false, localToolRoots: "/papers" };
const files = new Map([["/papers/a", "first"]]);
const links = new Set(["/papers/link", "/linked"]);
let approve = () => true;
Object.assign(globalThis, {
  settings,
  Zotero: { isWin: false, getMainWindow: () => ({}) },
  Services: {
    appinfo: { OS: "Linux" },
    prompt: {
      STD_YES_NO_BUTTONS: 1,
      BUTTON_POS_1_DEFAULT: 2,
      confirmEx: () => (approve() ? 0 : 1),
    },
  },
  Components: {
    interfaces: { nsIFile: {} },
    results: { NS_ERROR_FILE_NOT_FOUND: 1 },
    classes: {
      "@mozilla.org/file/local;1": {
        createInstance: () => ({
          path: "",
          initWithPath(path: string) {
            this.path = path;
          },
          exists() {
            return this.isDirectory() || this.isFile();
          },
          isDirectory() {
            return ["/papers", "/papers/sub", "C:\\papers", "/usr", "/usr/bin"].includes(this.path);
          },
          isSymlink() {
            if (!this.exists() && !links.has(this.path))
              throw Object.assign(new Error("missing"), { result: 1 });
            return links.has(this.path);
          },
          isFile() {
            return this.path === "/usr/bin/python3" || files.has(this.path);
          },
          isExecutable() {
            return this.path === "/usr/bin/python3";
          },
          isSpecial() {
            return false;
          },
        }),
      },
    },
  },
  ChromeUtils: {
    importESModule: () => ({
      Subprocess: {
        call: async () => {
          let output = "";
          return {
            stdin: {
              async write(data: string) {
                const r = JSON.parse(data);
                if (r.kind === "edit") files.set(r.path, r.content);
                else output = files.get(r.path) ?? "";
              },
              async close() {},
            },
            stdout: {
              async readString() {
                const text = output;
                output = "";
                return text;
              },
            },
            wait: async () => ({ exitCode: 0 }),
            kill() {},
          };
        },
      },
    }),
  },
});
const { localTools } = await bundleAndImport(
  "src/core/integrations/local/local-tools.ts",
  new Map([
    ["../../platform/config", "export const getSettings=()=>globalThis.settings"],
    ["../common", "export const tool=d=>d; export const ok=text=>({content:[{text}]})"],
    ["@earendil-works/pi-ai", "export const Type={Object:()=>({}),String:()=>({})}"],
  ]),
);
it("只有显式授权已存在的非链接目录才注册", () => {
  assert.deepEqual(localTools(), []);
  settings.localToolsEnabled = true;
  for (const root of ["", "/", "relative", "/linked", "/missing", "/papers/.."]) {
    settings.localToolRoots = root;
    assert.deepEqual(localTools(), []);
  }
  settings.localToolRoots = "/papers";
  assert.deepEqual(
    localTools().map((t: { name: string }) => t.name),
    ["read", "edit", "bash"],
  );
});

function invoke(name: string) {
  settings.localToolsEnabled = true;
  settings.localToolRoots = "/papers";
  const t = localTools().find((item: { name: string }) => item.name === name);
  return (params: Record<string, string>, signal?: AbortSignal) => t.execute("id", params, signal);
}
it("逐次确认写入，读回文本，确认期间撤销或替换链接时拒绝", async () => {
  const read = invoke("read"),
    edit = invoke("edit");
  const path = "/papers/a";
  await edit({ path: "/papers/new", content: "new" });
  assert.equal((await read({ path: "/papers/new" })).content[0].text, "new");
  await edit({ path, content: "changed" });
  assert.equal((await read({ path })).content[0].text, "changed");
  approve = () => false;
  await assert.rejects(edit({ path, content: "denied" }));
  approve = () => {
    links.add(path);
    return true;
  };
  await assert.rejects(edit({ path, content: "linked" }));
  links.delete(path);
  approve = () => {
    settings.localToolsEnabled = false;
    return true;
  };
  await assert.rejects(edit({ path, content: "revoked" }));
  await assert.rejects(read({ path }));
  assert.equal(files.get(path), "changed");
  approve = () => true;
});
it("拒绝越界、同名前缀、上层及末级链接", async () => {
  for (const name of ["read", "edit"]) {
    const run = invoke(name);
    for (const path of [
      "/papers2/a",
      "/papers/../a",
      "/papers/link/a",
      "/papers/link",
      "/a",
      "a",
      "/papers/a\n",
    ]) {
      await assert.rejects(run({ path, content: "blocked" }));
    }
  }
});

it("命令限制工作目录与操作，逐次确认、限长并杀死超时进程", async (t) => {
  const bash = invoke("bash");
  let calls = 0,
    kills = 0,
    hang = false;
  Object.assign(globalThis, {
    ChromeUtils: {
      importESModule: () => ({
        Subprocess: {
          call: async ({ command, workdir }: { command: string; workdir: string }) => {
            calls++;
            assert.equal(command, "/usr/bin/python3");
            assert.equal(workdir, "/");
            let data = "x".repeat(18000);
            return {
              stdout: {
                readString: async () => {
                  const s = data;
                  data = "";
                  return s;
                },
              },
              stdin: {
                write: async (data: string) => {
                  assert.deepEqual(JSON.parse(data), {
                    kind: "directory",
                    path: "/papers/sub",
                    args: ["ls"],
                  });
                },
                close: async () => {},
              },
              wait: () => (hang ? new Promise(() => {}) : Promise.resolve({ exitCode: 0 })),
              kill: () => {
                kills++;
              },
            };
          },
        },
      }),
    },
  });
  const params = { cwd: "/papers/sub", command: "ls" };
  await assert.rejects(bash({ ...params, cwd: "/papers/link" }));
  await assert.rejects(bash({ ...params, command: "ls; cat /etc/passwd" }));
  approve = () => false;
  await assert.rejects(bash(params));
  assert.equal(calls, 0);
  approve = () => true;
  const result = await bash(params);
  assert.match(result.content[0].text, /已截断/);
  assert.ok(result.content[0].text.length < 17000);
  hang = true;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = bash(params);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(10000);
  await assert.rejects(pending, /超时/);
  assert.equal(kills, 1);
});

it("不支持安全访问的平台不注册，即使存在有效授权目录", () => {
  settings.localToolsEnabled = true;
  settings.localToolRoots = "/papers";
  for (const os of ["WINNT", "Darwin", "unknown"]) {
    Services.appinfo.OS = os;
    assert.deepEqual(localTools(), []);
  }
  Services.appinfo.OS = "Linux";
});
it("进程启动失败时拒绝操作", async () => {
  const read = invoke("read");
  Object.assign(globalThis, { ChromeUtils: {} });
  await assert.rejects(read({ path: "/papers/a" }));
});
