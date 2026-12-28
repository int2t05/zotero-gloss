// Build the Zotero plugin: bundle core + web UI with esbuild, copy static assets,
// and pack everything into build/zotero-gloss-<version>.xpi
import { build } from "esbuild";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { crc32 as nodeCrc32, deflateRawSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
// --public: a build for distribution (GitHub Releases): never embeds the .env API key
const pub = process.argv.includes("--public");
if (dev && pub) throw new Error("--public builds cannot be dev builds");
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const content = path.join(root, "addon/content");

const buildId = Date.now().toString(36);
const common = {
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "firefox115",
  charset: "utf8",
  sourcemap: dev ? "inline" : false,
  minify: !dev,
  legalComments: "none",
  // __BUILD_ID__ busts the chrome stylesheet/script cache when the plugin is updated in place
  define: { __DEV__: JSON.stringify(dev), __BUILD_ID__: JSON.stringify(buildId) },
  logLevel: "warning",
};

await build({
  ...common,
  entryPoints: [path.join(root, "src/core/platform/index.ts")],
  outfile: path.join(content, "core.js"),
});
await build({
  ...common,
  entryPoints: {
    chat: path.join(root, "src/web/chat.tsx"),
    sessions: path.join(root, "src/web/sessions.tsx"),
    settings: path.join(root, "src/web/settings.tsx"),
  },
  outdir: content,
  jsx: "automatic",
  jsxImportSource: "preact",
});

// KaTeX stylesheet + fonts
const katexDist = path.join(root, "node_modules/katex/dist");
const vendor = path.join(content, "vendor/katex");
await rm(vendor, { recursive: true, force: true });
await mkdir(vendor, { recursive: true });
await cp(path.join(katexDist, "katex.min.css"), path.join(vendor, "katex.min.css"));
await cp(path.join(katexDist, "fonts"), path.join(vendor, "fonts"), {
  recursive: true,
  filter: (src) => !src.endsWith(".ttf") && !src.endsWith(".woff"),
});

// Mermaid (loaded lazily by the chat page)
await cp(
  path.join(root, "node_modules/mermaid/dist/mermaid.min.js"),
  path.join(content, "vendor/mermaid.min.js"),
);

// Stage + zip
const stage = path.join(root, "build/addon");
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
await cp(path.join(root, "addon"), stage, { recursive: true });
// Optional local API key from .env (git-ignored) → plugin default pref.
// The resulting XPI then contains the key: keep it to yourself.
let embeddedKey = false;
const envPath = path.join(root, ".env");
const allowLocalKey = !pub && !process.argv.includes("--no-local-key");
if (allowLocalKey && existsSync(envPath)) {
  const env = Object.fromEntries(
    (await readFile(envPath, "utf8"))
      .split(/\r?\n/)
      .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
      .filter(Boolean)
      .map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]),
  );
  if (env.DEEPSEEK_API_KEY) {
    const prefsPath = path.join(stage, "prefs.js");
    const prefs = await readFile(prefsPath, "utf8");
    await writeFile(
      prefsPath,
      prefs.replace(
        'pref("extensions.gloss.apiKey", "");',
        `pref("extensions.gloss.apiKey", ${JSON.stringify(env.DEEPSEEK_API_KEY)});`,
      ),
    );
    embeddedKey = true;
  }
}

const manifestPath = path.join(stage, "manifest.json");
const manifest = (await readFile(manifestPath, "utf8")).replace("__VERSION__", pkg.version);
await writeFile(manifestPath, manifest);

// Bust chrome:// cache for HTML pages referencing local CSS/JS when updating XPI in place
for (const page of ["chat.html", "settings.html", "sessions.html", "diagram.html"]) {
  const pagePath = path.join(stage, "content", page);
  if (!existsSync(pagePath)) continue;
  const html = await readFile(pagePath, "utf8");
  const busted = html.replace(
    /((?:href|src)=")(?!https?:|data:)([^"?#]+\.(?:css|js))(")/g,
    `$1$2?v=${buildId}$3`,
  );
  await writeFile(pagePath, busted);
}

const xpi = path.join(root, `build/zotero-gloss-${pkg.version}.xpi`);
if (existsSync(xpi)) await rm(xpi);
await writeZipDirectory(stage, xpi);
if (!allowLocalKey) {
  const prefs = await readFile(path.join(stage, "prefs.js"), "utf8");
  if (/apiKey", "[^"]+"/.test(prefs)) throw new Error("key-free build contains an API key");
}
console.log(
  `Built ${path.relative(root, xpi)}${dev ? " (dev)" : ""}${embeddedKey ? " — contains your DeepSeek API key from .env, do not share" : ""}`,
);

/** Cross-platform ZIP archive builder (forward-slash paths required by Firefox/Zotero XPI). */
async function writeZipDirectory(srcDir, outFile) {
  const files = [];
  const walk = async (dir) => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  await walk(srcDir);

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const rel = path.relative(srcDir, file).split(path.sep).join("/");
    const nameBuf = Buffer.from(rel, "utf8");
    const raw = await readFile(file);
    const st = await stat(file);
    const { dosTime, dosDate } = toDosDateTime(st.mtime);
    const crc = nodeCrc32(raw) >>> 0;
    const deflated = raw.length > 0 ? deflateRawSync(raw, { level: 9 }) : raw;
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  await writeFile(outFile, Buffer.concat([...localParts, ...centralParts, eocd]));
}

function toDosDateTime(date) {
  const y = Math.max(1980, date.getFullYear());
  const dosDate = ((y - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  return { dosDate, dosTime };
}
