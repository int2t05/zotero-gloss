import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { runLiveAgent, runLiveOutline } from "./smoke-live-scenarios.mjs";

// CC BY，来源与题目一起存入每次运行的清单。标准答案仅供离线判分。
const papers = [
  {
    id: "pmed.1000316",
    title: "Social Relationships and Mortality Risk: A Meta-analytic Review",
    author: "Holt-Lunstad et al. (2010)",
    sha256: "86eaa5e1777618dff75d843b32c4f2d743994c97a83036737556001f69c53930",
    pages: 20,
    page: 1,
    question:
      "在摘要 Results 中检索 random effects，报告纳入研究数量和加权平均 OR（保留两位小数）。",
    answers: ["148", "1.50"],
    topics: [
      "社会关系|社会联系|社会联结|社交|social relationships",
      "死亡|生存|mortality|survival",
    ],
  },
  {
    id: "pone.0000308",
    title: "Sharing Detailed Research Data Is Associated with Increased Citation Rate",
    author: "Piwowar et al. (2007)",
    sha256: "b52ca44dfd09d240543b80315f0cd43fe9ba7946f2b5650d5580213ed5d9186c",
    pages: 5,
    page: 2,
    question:
      "检索 Characteristics of Eligible Trials，读取 Table 1 的 TOTAL 行，分别给出共享和未共享数据的文章数。",
    answers: ["41", "44"],
    topics: [
      "数据共享|共享数据|数据分享|data sharing|sharing data",
      "引用|被引|引文|citation|citations",
    ],
  },
  {
    id: "pone.0001435",
    title:
      "Sex Specific Gene Regulation and Expression QTLs in Mouse Macrophages from a Strain Intercross",
    author: "Bhasin et al. (2008)",
    sha256: "a1965c2245c33025126c99db83b8fe7085743d0f87cfa319e95df378491482aa",
    pages: 8,
    page: 2,
    question:
      "检索 grandparental，读取正文相邻段落，报告雄性小鼠 trans eQTL 占全部雄性 eQTL 的百分比及其平均 LOD 值。",
    answers: ["70%", "3.64"],
    topics: ["性别|sex", "巨噬细胞|macrophages", "eQTL|eQTLs|表达数量性状"],
  },
].map((p) => ({
  ...p,
  question:
    "请先调用 paper_search 定位，再调用 paper_read 核实原文。" +
    p.question +
    "仅按顺序用阿拉伯数字简答并在末尾标明物理页码 [Page N]。",
}));

async function fixture(paper, tmpRoot) {
  const cache = join(homedir(), ".cache", "zotero-gloss", "papers");
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const name = paper.id + ".pdf";
  const path = join(cache, name);
  let bytes;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const journal = paper.id.startsWith("pmed") ? "plosmedicine" : "plosone";
    bytes = execFileSync(
      "curl",
      [
        "-q",
        "-fsS",
        "--max-time",
        "60",
        "https://journals.plos.org/" +
          journal +
          "/article/file?id=10.1371/journal." +
          paper.id +
          "&type=printable",
      ],
      { maxBuffer: 10000000 },
    );
  }
  if (createHash("sha256").update(bytes).digest("hex") !== paper.sha256)
    throw new Error("论文校验失败 " + name);
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 }).catch((e) => {
    if (e.code !== "EEXIST") throw e;
  });
  const file = join(tmpRoot, name);
  await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  let item;
  return async (evaluate) =>
    (item ??= await evaluate(`
 const parent=new Zotero.Item("journalArticle");
 parent.setField("title",${JSON.stringify(paper.title)});
 const parentID=await parent.saveTx();
 const att=await Zotero.Attachments.importFromFile({file:${JSON.stringify(file)},parentItemID:parentID});
 return {libraryID:parent.libraryID,itemKey:parent.key,attachmentKey:att.key,parentID,attachmentID:att.id};
 `));
}

export async function prepareBenchmark(tmpRoot, model) {
  const root = join(homedir(), ".local", "state", "zotero-gloss", "bench");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(root, new Date().toISOString() + "-"));
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify({ papers, model, revision }, null, 2),
    { mode: 0o600 },
  );
  console.log("[benchmark]", directory);
  const tasks = [];
  for (const paper of papers) {
    const importItem = await fixture(paper, tmpRoot);
    for (const [stage, run] of [
      ["agent", runLiveAgent],
      ["outline", runLiveOutline],
    ]) {
      const outDir = join(directory, paper.id, stage);
      await mkdir(outDir, { recursive: true, mode: 0o700 });
      const { id, title, pages, question } = paper;
      tasks.push([
        "bench-" + id + "-" + stage,
        title,
        run,
        { outDir, importItem, paper: { id, title, pages, question } },
      ]);
    }
  }
  return { directory, tasks };
}
