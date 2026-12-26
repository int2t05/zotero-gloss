import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildAgyStreamArgs,
  buildInvocation,
  cliModelEntries,
  formatAgyStreamTurn,
  isFixedEffortModel,
  mapEffort,
  parseAgyModelsOutput,
  parseCliModelId,
} from "../src/core/runtime/agents/providers.ts";
import {
  parseNpmrcPrefix,
  winExecExtensions,
  winExtraDirs,
  winSearchCandidates,
} from "../src/core/runtime/agents/proc.ts";

test("model ids", () => {
  assert.deepEqual(parseCliModelId("claude-code"), { provider: "claude-code", model: "" });
  assert.deepEqual(parseCliModelId("codex:gpt-5.5"), { provider: "codex", model: "gpt-5.5" });
  assert.deepEqual(parseCliModelId("agy:gemini-3.8-flash-medium"), {
    provider: "agy",
    model: "gemini-3.8-flash-medium",
  });
  assert.equal(parseCliModelId("deepseek-flash"), null);
  assert.equal(parseCliModelId(""), null);
});

test("effort mapping and agy model catalog discovery", () => {
  assert.equal(mapEffort("claude-code", "off"), "low");
  assert.equal(mapEffort("claude-code", "max"), "max");
  assert.equal(mapEffort("codex", "max"), "xhigh");
  assert.equal(mapEffort("agy", "medium"), "medium");
  assert.equal(mapEffort("agy", undefined), undefined);

  const catalog = parseAgyModelsOutput(
    [
      "Fetching available models...",
      "gemini-4-neon-high\tGemini 4 Neon (High)",
      "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
      "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
      "gemini-4-neon-low\tGemini 4 Neon (Low)",
      "gemini-4-carbon-medium\tGemini 4 Carbon (Medium)",
      "gemini-4-carbon-high\tGemini 4 Carbon (High)",
      "gemini-4-carbon-low\tGemini 4 Carbon (Low)",
      "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
      "gpt-oss-120b-medium\tGPT-OSS 120B (Medium)",
    ].join("\n"),
  );
  assert.deepEqual(catalog, [
    { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon", efforts: ["low", "medium", "high"] },
    { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)", efforts: [] },
    { id: "gpt-oss-120b-medium", label: "GPT-OSS 120B (Medium)", efforts: [] },
  ]);

  // Fixed-effort models must never emit --effort (avoids agy "invalid model selection")
  assert.equal(isFixedEffortModel("gemini-pro-orchestrator-neon"), true);
  assert.equal(isFixedEffortModel("gemini-3.8-flash-medium"), true);
  assert.equal(isFixedEffortModel("gemini-4-carbon"), false);
  assert.equal(mapEffort("agy", "medium", "gemini-pro-orchestrator-neon", catalog), undefined);
  assert.equal(mapEffort("agy", "medium", "gemini-pro-orchestrator-neon", []), undefined);
  assert.equal(mapEffort("agy", "high", "gemini-3.8-flash-medium", []), undefined);
  assert.equal(mapEffort("agy", "medium", "gpt-oss-120b-medium", catalog), undefined);
  assert.ok(
    !buildAgyStreamArgs({ model: "gemini-pro-orchestrator-neon", effort: "medium" }).includes(
      "--effort",
    ),
  );
  assert.ok(
    !buildAgyStreamArgs({ model: "gemini-3.8-flash-medium", effort: "high" }).includes("--effort"),
  );

  // Family models clamp effort to their exact supported tiers
  assert.equal(mapEffort("agy", "max", "gemini-4-carbon", catalog), "high");
  assert.equal(mapEffort("agy", "medium", "gemini-4-carbon", catalog), "medium");

  const entries = cliModelEntries({ agy: true }, { agy: "gemini-pro-orchestrator-neon" }, catalog);
  assert.deepEqual(
    entries.map((e) => [e.id, e.name, e.efforts.length]),
    [
      ["agy", "Antigravity（默认模型）", 5],
      ["agy:gemini-4-neon", "Antigravity · Gemini 4 Neon", 4],
      ["agy:gemini-4-carbon", "Antigravity · Gemini 4 Carbon", 3],
      ["agy:gemini-pro-orchestrator-neon", "Antigravity · Orchestrator (Neon)", 0],
      ["agy:gpt-oss-120b-medium", "Antigravity · GPT-OSS 120B (Medium)", 0],
    ],
  );
});

test("model entries for enabled providers only", () => {
  const e = cliModelEntries(
    { "claude-code": true, agy: true },
    { "claude-code": "sonnet, opus sonnet", codex: "gpt-5.5" },
  );
  assert.deepEqual(
    e.map((x) => x.id),
    ["claude-code", "claude-code:sonnet", "claude-code:opus", "agy"],
  );
});

test("claude: tools only through the MCP bridge, resume vs new session, inline images", () => {
  const inv = buildInvocation("claude-code", {
    prompt: "hi",
    systemPrompt: "You are Pi.",
    mcpUrl: "http://127.0.0.1:23119/gloss/mcp/t",
    model: "sonnet",
    effort: "high",
    isolate: true,
    newSessionId: "u-1",
    images: [{ data: "AAA", mimeType: "image/png" }],
  });
  const a = inv.args;
  assert.equal(a[a.indexOf("--tools") + 1], "");
  const mcpConfig = a[a.indexOf("--mcp-config") + 1];
  assert.ok(mcpConfig !== undefined);
  assert.deepEqual(JSON.parse(mcpConfig), {
    mcpServers: { zotero: { type: "http", url: "http://127.0.0.1:23119/gloss/mcp/t" } },
  });
  assert.equal(a[a.indexOf("--allowedTools") + 1], "mcp__zotero");
  assert.ok(!a.includes("--system-prompt"), "must append rather than replace CLI system prompt");
  assert.equal(a[a.indexOf("--append-system-prompt") + 1], "You are Pi.");
  assert.equal(a[a.indexOf("--setting-sources") + 1], "");
  assert.equal(a[a.indexOf("--session-id") + 1], "u-1");
  assert.ok(!a.includes("--resume"));
  const msg = JSON.parse(inv.stdin);
  assert.equal(msg.message.content[0].text, "hi");
  assert.deepEqual(msg.message.content[1], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "AAA" },
  });

  const resumed = buildInvocation("claude-code", { prompt: "again", resumeId: "u-1" }).args;
  assert.equal(resumed[resumed.indexOf("--resume") + 1], "u-1");
  assert.ok(!resumed.includes("--mcp-config"), "one-shot without MCP");
});

test("codex: new thread vs resume; images before flags; prompt on stdin", () => {
  const fresh = buildInvocation("codex", {
    prompt: "explain",
    systemPrompt: "You are Pi.",
    instructionsInWorkspace: true,
    mcpUrl: "http://x/t",
    imagePaths: ["/w/a.png"],
    effort: "high",
  });
  assert.deepEqual(fresh.args.slice(0, 3), ["exec", "-i", "/w/a.png"]);
  assert.ok(fresh.args.includes('mcp_servers.zotero.url="http://x/t"'));
  assert.ok(fresh.args.includes('model_reasoning_effort="high"'));
  assert.equal(fresh.args[fresh.args.length - 1], "-");
  assert.equal(fresh.stdin, "explain", "AGENTS.md carries the instructions");

  const resumed = buildInvocation("codex", { prompt: "more", resumeId: "th-1", isolate: true });
  assert.deepEqual(resumed.args.slice(0, 2), ["exec", "resume"]);
  assert.deepEqual(resumed.args.slice(-2), ["th-1", "-"]);
  assert.ok(resumed.args.includes("--ignore-user-config"));

  const oneShot = buildInvocation("codex", {
    prompt: "translate",
    systemPrompt: "Translate.",
    ephemeral: true,
  });
  assert.ok(oneShot.args.includes("--ephemeral"));
  assert.match(oneShot.stdin, /^<instructions>\nTranslate\.\n<\/instructions>\n\ntranslate$/);
});

test("agy: prompt sent as stream-json on stdin (avoids Windows 32KB argv limit); ephemeral disables slash commands", () => {
  const longPaper = "A".repeat(70_000);
  const fresh = buildInvocation("agy", {
    prompt: `- list\n${longPaper}`,
    systemPrompt: "You are Pi.",
    agyMode: "auto",
    model: "gemini-x",
    imagePaths: ["/w/a.png"],
    ephemeral: true,
  });
  assert.ok(
    fresh.args.every((a) => a.length < 200),
    "argv stays short even for 70k-char outline prompts",
  );
  assert.ok(fresh.args.includes("--input-format") && fresh.args.includes("stream-json"));
  assert.ok(fresh.args.includes("--disable-slash-commands"));
  assert.ok(fresh.args.includes("--dangerously-skip-permissions"));
  assert.ok(!fresh.args.includes("--mode"));
  const freshTurn = JSON.parse(fresh.stdin);
  assert.equal(freshTurn.event, "user");
  assert.ok(freshTurn.message.content.startsWith("<instructions>\nYou are Pi."));
  assert.match(freshTurn.message.content, /\(Attached image files: \/w\/a\.png\)$/);
  assert.ok(freshTurn.message.content.includes(longPaper));

  const planned = buildInvocation("agy", { prompt: "plan", agyMode: "plan" });
  assert.equal(planned.args[planned.args.indexOf("--mode") + 1], "plan");
  assert.ok(!planned.args.includes("--disable-slash-commands"));

  const resumed = buildInvocation("agy", {
    prompt: "next",
    systemPrompt: "You are Pi.",
    resumeId: "c-1",
  });
  assert.equal(resumed.args[resumed.args.indexOf("--conversation") + 1], "c-1");
  assert.deepEqual(JSON.parse(resumed.stdin), { event: "user", message: { content: "next" } });
});

test("windows executable search prefers .exe/.com over .cmd/.bat and never returns extensionless POSIX shims", () => {
  const exts = winExecExtensions(".COM;.EXE;.BAT;.CMD;.JS;.VBS");
  assert.deepEqual(exts.slice(0, 2), [".com", ".exe"]);
  assert.ok(!exts.includes(".js") && !exts.includes(""));
  const cands = winSearchCandidates(
    "codex",
    "D:\\nodejs\\node_global;C:\\Users\\me\\.local\\bin\\",
    ".EXE;.CMD",
  );
  assert.deepEqual(cands, [
    "D:\\nodejs\\node_global\\codex.exe",
    "D:\\nodejs\\node_global\\codex.com",
    "D:\\nodejs\\node_global\\codex.cmd",
    "D:\\nodejs\\node_global\\codex.bat",
    "C:\\Users\\me\\.local\\bin\\codex.exe",
    "C:\\Users\\me\\.local\\bin\\codex.com",
    "C:\\Users\\me\\.local\\bin\\codex.cmd",
    "C:\\Users\\me\\.local\\bin\\codex.bat",
  ]);
  assert.deepEqual(winSearchCandidates("agy.exe", "C:\\agy\\bin"), ["C:\\agy\\bin\\agy.exe"]);
});

test("parseNpmrcPrefix extracts prefix and ignores comments and quotes", () => {
  assert.equal(
    parseNpmrcPrefix(
      "# comment\n; another\nregistry=https://registry.npmmirror.com\nprefix=D:\\Developtools\\nodejs\\node_global\n",
    ),
    "D:\\Developtools\\nodejs\\node_global",
  );
  assert.equal(parseNpmrcPrefix('prefix = "D:\\Custom npm\\global"\r\n'), "D:\\Custom npm\\global");
  assert.equal(parseNpmrcPrefix("cache=D:\\cache\n"), "");
});

test("winExtraDirs includes custom npm prefix and deduplicates case-insensitively", () => {
  const dirs = winExtraDirs(
    {
      NPM_CONFIG_PREFIX: "D:\\Developtools\\nodejs\\node_global\\",
      APPDATA: "C:\\Users\\me\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
      NVM_SYMLINK: "C:\\nvm4w\\nodejs",
      ProgramFiles: "C:\\Program Files",
    },
    "C:\\Users\\me",
    "d:\\developtools\\nodejs\\node_global",
  );
  assert.equal(dirs[0], "D:\\Developtools\\nodejs\\node_global");
  assert.equal(
    dirs.filter((d) => d.toLowerCase() === "d:\\developtools\\nodejs\\node_global").length,
    1,
  );
  assert.ok(dirs.includes("C:\\Users\\me\\AppData\\Roaming\\npm"));
  assert.ok(dirs.includes("C:\\Users\\me\\AppData\\Local\\agy\\bin"));
  assert.ok(dirs.includes("C:\\Users\\me\\.local\\bin"));
  assert.ok(dirs.includes("C:\\nvm4w\\nodejs"));
  assert.ok(dirs.includes("C:\\Program Files\\nodejs"));

  const cands = winSearchCandidates("codex", dirs.join(";"), ".EXE;.CMD");
  assert.equal(cands[0], "D:\\Developtools\\nodejs\\node_global\\codex.exe");
  assert.equal(cands[2], "D:\\Developtools\\nodejs\\node_global\\codex.cmd");
});

test("agy: persistent stream-json args and NDJSON turn payload", () => {
  const args = buildAgyStreamArgs({
    resumeId: "c-1",
    agyMode: "auto",
    model: "gemini-x",
    effort: "medium",
  });
  assert.deepEqual(args, [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--conversation",
    "c-1",
    "--dangerously-skip-permissions",
    "--model",
    "gemini-x",
    "--effort",
    "medium",
  ]);
  const first = JSON.parse(
    formatAgyStreamTurn({ prompt: "hi", systemPrompt: "You are Pi.", imagePaths: ["/w/a.png"] }),
  );
  assert.equal(first.event, "user");
  assert.match(
    first.message.content,
    /^<instructions>\nYou are Pi\.\n<\/instructions>\n\nhi\n\n\(Attached image files: \/w\/a\.png\)$/,
  );
  const second = JSON.parse(
    formatAgyStreamTurn({ prompt: "follow up", systemPrompt: "You are Pi.", resumeId: "c-1" }),
  );
  assert.deepEqual(second, { event: "user", message: { content: "follow up" } });
});
