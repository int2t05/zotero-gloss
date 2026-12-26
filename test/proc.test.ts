import assert from "node:assert/strict";
import { spawn as nodeSpawn } from "node:child_process";
import { describe, it } from "node:test";
import * as proc from "../src/core/runtime/agents/proc.ts";

// proc.ts 在首次调用 sp() 时缓存 Subprocess 对象引用，此处用代理把每次测试的实现转发到当前活跃替身。
let activeSubprocess: Record<string, unknown> = {};
const subprocessProxy: Record<string, unknown> = {
  get ERROR_BAD_EXECUTABLE() {
    return activeSubprocess["ERROR_BAD_EXECUTABLE"];
  },
  getEnvironment: () => (activeSubprocess["getEnvironment"] as () => Record<string, string>)(),
  pathSearch: (name: string, opts: unknown) =>
    (activeSubprocess["pathSearch"] as (n: string, o: unknown) => Promise<string>)(name, opts),
  call: (spec: unknown) => (activeSubprocess["call"] as (s: unknown) => Promise<unknown>)(spec),
};

/** 将 Node Readable 流适配为 Firefox Subprocess pipe 的 `readString()` 接口。 */
function makePipeReader(stream: NodeJS.ReadableStream | null) {
  const chunks: string[] = [];
  let done = false;
  let waiting: (() => void) | null = null;
  const wake = () => {
    const fn = waiting;
    waiting = null;
    fn?.();
  };
  if (stream) {
    stream.setEncoding("utf8");
    stream.on("data", (d: string) => {
      chunks.push(d);
      wake();
    });
    stream.on("end", () => {
      done = true;
      wake();
    });
    stream.on("error", () => {
      done = true;
      wake();
    });
  } else {
    done = true;
  }
  return {
    async readString(): Promise<string> {
      while (chunks.length === 0 && !done) {
        await new Promise<void>((resolve) => {
          waiting = resolve;
        });
      }
      return chunks.shift() ?? "";
    },
  };
}

/** 构造基于真实 `node:child_process` 的最小 Subprocess.sys.mjs 适配器。 */
function createNodeSubprocessAdapter(
  options: {
    env?: Record<string, string>;
    onPathSearch?: (name: string, opts: unknown) => Promise<string>;
  } = {},
) {
  const adapter = {
    ERROR_BAD_EXECUTABLE: "ERROR_BAD_EXECUTABLE",
    getEnvironment() {
      return { ...(options.env ?? {}) };
    },
    async pathSearch(name: string, opts: unknown) {
      if (options.onPathSearch) return options.onPathSearch(name, opts);
      const err = new Error(`not found: ${name}`) as Error & { errorCode?: string };
      err.errorCode = adapter.ERROR_BAD_EXECUTABLE;
      throw err;
    },
    async call(spec: {
      command: string;
      arguments?: string[];
      workdir?: string | null;
      environment?: Record<string, string>;
      stderr?: string;
    }) {
      const child = nodeSpawn(spec.command, spec.arguments ?? [], {
        cwd: spec.workdir ?? undefined,
        env: { ...process.env, ...(spec.environment ?? {}) },
        stdio: ["pipe", "pipe", spec.stderr === "ignore" ? "ignore" : "pipe"],
      });
      const exitPromise = new Promise<{ exitCode: number }>((resolve) => {
        child.on("close", (code) => resolve({ exitCode: code ?? -1 }));
        child.on("error", () => resolve({ exitCode: -1 }));
      });
      return {
        stdout: makePipeReader(child.stdout),
        stderr: makePipeReader(child.stderr),
        stdin: {
          write: (data: string) =>
            new Promise<void>((resolve, reject) => {
              if (!child.stdin) return resolve();
              child.stdin.write(data, (err) => (err ? reject(err) : resolve()));
            }),
          close: () =>
            new Promise<void>((resolve) => {
              if (!child.stdin) return resolve();
              child.stdin.end(() => resolve());
            }),
        },
        wait: () => exitPromise,
        kill: () => {
          child.kill("SIGKILL");
        },
      };
    },
  };
  return adapter;
}

/** 创建可注入的模拟 Subprocess.sys.mjs（支持自定义 `call`）。 */
function makeStringPipe(text: string) {
  let sent = false;
  return {
    async readString() {
      if (sent) return "";
      sent = true;
      return text;
    },
  };
}

/** 临时安装 Zotero / ChromeUtils / Services / Components / IOUtils 宿主全局并切换 subprocess 代理、清空 PATH 缓存。 */
async function withFreshProc<T>(
  setup: {
    isWin?: boolean;
    homeDir?: string;
    files?: Record<string, { type?: string; content?: string }>;
    subprocess: Record<string, unknown>;
    debugLogs?: string[];
    loggedErrors?: unknown[];
  },
  fn: (proc: typeof import("../src/core/runtime/agents/proc.ts")) => Promise<T>,
): Promise<T> {
  const g = globalThis as Record<string, unknown>;
  const keys = ["Zotero", "ChromeUtils", "Services", "Components", "IOUtils"] as const;
  const saved = new Map<string, unknown>(keys.map((k) => [k, g[k]]));
  const files = setup.files ?? {};
  const debugLogs = setup.debugLogs ?? [];
  const loggedErrors = setup.loggedErrors ?? [];

  g["Zotero"] = {
    isWin: !!setup.isWin,
    debug: (m: string) => debugLogs.push(m),
    logError: (e: unknown) => loggedErrors.push(e),
  };
  g["ChromeUtils"] = {
    importESModule: () => ({ Subprocess: subprocessProxy }),
  };
  activeSubprocess = setup.subprocess;
  proc.invalidateSearchPath();
  g["Services"] = {
    dirsvc: {
      get: () => {
        if (setup.homeDir === undefined) throw new Error("no home");
        return { path: setup.homeDir };
      },
    },
  };
  g["Components"] = { interfaces: { nsIFile: {} } };
  g["IOUtils"] = {
    stat: async (p: string) => {
      const f = files[p];
      if (!f) throw new Error(`ENOENT: ${p}`);
      return { type: f.type ?? "regular" };
    },
    readUTF8: async (p: string) => {
      const f = files[p];
      if (!f || f.content === undefined) throw new Error(`ENOENT: ${p}`);
      return f.content;
    },
  };

  try {
    return await fn(proc);
  } finally {
    proc.invalidateSearchPath();
    activeSubprocess = {};
    for (const k of keys) {
      const prev = saved.get(k);
      if (prev === undefined) delete g[k];
      else g[k] = prev;
    }
  }
}

describe("proc executable resolution & searchPath", () => {
  it("resolves custom path and errors on missing or directory path (POSIX)", async () => {
    await withFreshProc(
      {
        isWin: false,
        homeDir: "/home/u",
        files: {
          "/custom/tool": { type: "regular" },
          "/custom/dir": { type: "directory" },
        },
        subprocess: createNodeSubprocessAdapter({ env: { PATH: "/usr/bin", SHELL: "/bin/sh" } }),
      },
      async (proc) => {
        assert.equal(await proc.resolveExecutable("tool", " /custom/tool "), "/custom/tool");
        await assert.rejects(
          () => proc.resolveExecutable("tool", "/custom/missing"),
          /找不到可执行文件/,
        );
        await assert.rejects(
          () => proc.resolveExecutable("tool", "/custom/dir"),
          /找不到可执行文件/,
        );
      },
    );
  });

  it("looks up POSIX executable via login shell PATH and handles pathSearch errors", async () => {
    const seenPaths: string[] = [];
    const subprocess = {
      ERROR_BAD_EXECUTABLE: "BAD_EXEC",
      getEnvironment: () => ({ PATH: "/usr/bin", SHELL: "/bin/sh" }),
      call: async () => ({
        stdout: makeStringPipe("__ZPATH__/custom/login/bin:/usr/bin__ZPATH__"),
        stdin: { close: async () => {} },
        wait: async () => ({ exitCode: 0 }),
        kill: () => {},
      }),
      pathSearch: async (name: string, opts: { PATH: string }) => {
        seenPaths.push(opts.PATH);
        if (name === "ok-bin") return "/custom/login/bin/ok-bin";
        if (name === "missing-bin") {
          const err = new Error("missing") as Error & { errorCode?: string };
          err.errorCode = "BAD_EXEC";
          throw err;
        }
        throw new Error("permission denied");
      },
    };

    await withFreshProc({ isWin: false, homeDir: "/home/u", subprocess }, async (proc) => {
      const found = await proc.resolveExecutable("ok-bin");
      assert.equal(found, "/custom/login/bin/ok-bin");
      assert.match(seenPaths[0] ?? "", /\/custom\/login\/bin/);
      assert.match(seenPaths[0] ?? "", /\/opt\/homebrew\/bin/);

      await assert.rejects(() => proc.resolveExecutable("missing-bin"), /在 PATH 中找不到/);
      await assert.rejects(() => proc.resolveExecutable("boom-bin"), /查找 boom-bin 失败/);
    });
  });

  it("falls back gracefully when login shell PATH lookup fails or home dir is unavailable", async () => {
    const debugLogs: string[] = [];
    const subprocess = {
      getEnvironment: () => ({ PATH: "/base/bin", SHELL: "bad shell" }),
      call: async () => {
        throw new Error("shell crashed");
      },
    };

    await withFreshProc({ isWin: false, debugLogs, subprocess }, async (proc) => {
      const p = await proc.searchPath();
      assert.match(p, /^\/base\/bin/);
      assert.ok(debugLogs.some((m) => m.includes("login shell PATH lookup failed")));
    });
  });

  it("resolves Windows executables with .exe preference and reads npm prefix from env, .npmrc, or npm", async () => {
    // 1) NPM_CONFIG_PREFIX from env + extensionless custom path resolves to .exe
    await withFreshProc(
      {
        isWin: true,
        homeDir: "C:\\Users\\u",
        files: {
          "C:\\tools\\mycli.exe": { type: "regular" },
          "C:\\custom-npm\\agy.cmd": { type: "regular" },
          "C:\\custom-npm\\agy.exe": { type: "regular" },
        },
        subprocess: {
          getEnvironment: () => ({
            PATH: "C:\\Windows\\System32",
            PATHEXT: ".CMD;.EXE",
            NPM_CONFIG_PREFIX: "C:\\custom-npm",
          }),
        },
      },
      async (proc) => {
        assert.equal(
          await proc.resolveExecutable("mycli", "C:\\tools\\mycli"),
          "C:\\tools\\mycli.exe",
        );
        assert.equal(await proc.resolveExecutable("agy"), "C:\\custom-npm\\agy.exe");
        await assert.rejects(() => proc.resolveExecutable("absent"), /在 PATH 中找不到 absent/);
      },
    );

    // 2) Prefix from ~/.npmrc
    await withFreshProc(
      {
        isWin: true,
        homeDir: "C:\\Users\\u",
        files: {
          "C:\\Users\\u\\.npmrc": { content: '# comment\nprefix="C:\\npm-from-rc"\n' },
        },
        subprocess: {
          getEnvironment: () => ({ PATH: "C:\\Windows\\System32" }),
        },
      },
      async (proc) => {
        const p = await proc.searchPath();
        assert.ok(p.includes("C:\\npm-from-rc"));
      },
    );

    // 3) Prefix from `npm prefix -g`
    await withFreshProc(
      {
        isWin: true,
        homeDir: "C:\\Users\\u",
        files: {
          "C:\\Program Files\\nodejs\\npm.cmd": { type: "regular" },
        },
        subprocess: {
          getEnvironment: () => ({
            PATH: "C:\\Windows\\System32",
            ProgramFiles: "C:\\Program Files",
          }),
          call: async () => ({
            stdout: makeStringPipe("C:\\npm-from-cli\r\n"),
            stdin: { close: async () => {} },
            wait: async () => ({ exitCode: 0 }),
            kill: () => {},
          }),
        },
      },
      async (proc) => {
        const p = await proc.searchPath();
        assert.ok(p.includes("C:\\npm-from-cli"));
      },
    );
  });

  it("handles Windows npm prefix non-zero exit, missing npm, and lookup error", async () => {
    const debugLogs: string[] = [];
    await withFreshProc(
      {
        isWin: true,
        homeDir: "C:\\Users\\u",
        debugLogs,
        files: {
          "C:\\Program Files\\nodejs\\npm.cmd": { type: "regular" },
        },
        subprocess: {
          getEnvironment: () => ({
            PATH: "C:\\Windows\\System32",
            ProgramFiles: "C:\\Program Files",
          }),
          call: async () => ({
            stdout: makeStringPipe("ignored"),
            stdin: { close: async () => {} },
            wait: async () => ({ exitCode: 1 }),
            kill: () => {},
          }),
        },
      },
      async (proc) => {
        const p = await proc.searchPath();
        assert.ok(!p.includes("ignored"));
      },
    );

    await withFreshProc(
      {
        isWin: true,
        homeDir: "C:\\Users\\u",
        debugLogs,
        subprocess: {
          getEnvironment: () => ({ PATH: "C:\\Windows\\System32" }),
        },
      },
      async (proc) => {
        const p = await proc.searchPath();
        assert.ok(p.includes("C:\\Windows\\System32"));
      },
    );

    await withFreshProc(
      {
        isWin: true,
        homeDir: "C:\\Users\\u",
        debugLogs,
        files: {
          "C:\\Program Files\\nodejs\\npm.cmd": { type: "regular" },
        },
        subprocess: {
          getEnvironment: () => ({
            PATH: "C:\\Windows\\System32",
            ProgramFiles: "C:\\Program Files",
          }),
          call: async () => {
            throw new Error("spawn failed");
          },
        },
      },
      async (proc) => {
        await proc.searchPath();
        assert.ok(debugLogs.some((m) => m.includes("Windows npm prefix lookup failed")));
      },
    );
  });
});

describe("proc spawn, spawnInteractive, and runCapture with real node child process", () => {
  it("runCapture returns stdout, stderr, and exit code", async () => {
    await withFreshProc(
      {
        isWin: process.platform === "win32",
        homeDir: "",
        subprocess: createNodeSubprocessAdapter({ env: { PATH: process.env["PATH"] ?? "" } }),
      },
      async (proc) => {
        const ok = await proc.runCapture(
          process.execPath,
          ["-e", 'process.stdout.write("hello"); process.stderr.write("warn");'],
          5000,
        );
        assert.equal(ok.code, 0);
        assert.equal(ok.stdout, "hello");
        assert.equal(ok.stderr, "warn");

        const fail = await proc.runCapture(
          process.execPath,
          ["-e", 'process.stderr.write("boom"); process.exit(3);'],
          5000,
        );
        assert.equal(fail.code, 3);
        assert.equal(fail.stderr, "boom");
      },
    );
  });

  it("spawn writes stdin and logs onStdout callback errors without crashing", async () => {
    const loggedErrors: unknown[] = [];
    await withFreshProc(
      {
        isWin: process.platform === "win32",
        homeDir: "",
        loggedErrors,
        subprocess: createNodeSubprocessAdapter({ env: { PATH: process.env["PATH"] ?? "" } }),
      },
      async (proc) => {
        const child = await proc.spawn(
          process.execPath,
          ["-e", "process.stdin.pipe(process.stdout);"],
          {
            stdin: "echo-payload",
            onStdout: () => {
              throw new Error("consumer failed");
            },
          },
        );
        const code = await child.wait();
        assert.equal(code, 0);
        assert.ok(loggedErrors.length >= 1);
      },
    );
  });

  it("spawnInteractive supports write and closeStdin across turns", async () => {
    await withFreshProc(
      {
        isWin: process.platform === "win32",
        homeDir: "",
        subprocess: createNodeSubprocessAdapter({ env: { PATH: process.env["PATH"] ?? "" } }),
      },
      async (proc) => {
        let out = "";
        const child = await proc.spawnInteractive(
          process.execPath,
          [
            "-e",
            'process.stdin.on("data", (d) => process.stdout.write(d.toString().toUpperCase()));',
          ],
          { onStdout: (c: string) => (out += c) },
        );
        await child.write("abc");
        await child.closeStdin();
        const code = await child.wait();
        assert.equal(code, 0);
        assert.equal(out, "ABC");
      },
    );
  });

  it("runCapture kills a long-running process when timeout expires", async () => {
    await withFreshProc(
      {
        isWin: process.platform === "win32",
        homeDir: "",
        subprocess: createNodeSubprocessAdapter({ env: { PATH: process.env["PATH"] ?? "" } }),
      },
      async (proc) => {
        const start = Date.now();
        const res = await proc.runCapture(
          process.execPath,
          ["-e", "setTimeout(() => {}, 10000);"],
          150,
        );
        assert.notEqual(res.code, 0);
        assert.ok(Date.now() - start < 4000, "timeout should kill the child process quickly");
      },
    );
  });

  it("withProcessTimeout swallows errors thrown by kill()", async () => {
    await withFreshProc(
      {
        isWin: false,
        homeDir: "",
        subprocess: createNodeSubprocessAdapter(),
      },
      async (proc) => {
        await assert.rejects(
          () =>
            proc.withProcessTimeout(
              () => {
                throw new Error("already exited");
              },
              10,
              async () => {
                throw new Error("task failed");
              },
            ),
          /task failed/,
        );
      },
    );
  });
});
