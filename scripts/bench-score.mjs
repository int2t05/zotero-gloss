import { readFileSync } from "node:fs";
import path, { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

function pattern(term) {
  const trimmed = term.trim();
  const literal = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!literal) throw new Error("空评分词");
  return new RegExp(
    // 数字两侧同时排除小数点与千分位逗号（如 1,148 / 42,000），保留带空格的逗号列表（如 1, 148）。
    (/^\d/.test(trimmed) ? "(?<!\\w|\\d[.,])" : /^\w/.test(trimmed) ? "(?<!\\w)" : "") +
      literal +
      (/\d$/.test(trimmed) ? "(?!\\w|[.,]\\d)" : /\w$/.test(trimmed) ? "(?!\\w)" : ""),
    "i",
  );
}

function contains(text, term) {
  return pattern(term).test(text.replace(/\s+/g, " "));
}

function agentChecks(paper, events) {
  const tools = events.filter((e) => e.type === "tool" && e.result);
  const reads = tools.filter((e) => e.name === "paper_read");
  const answer = events.findLast((e) => e.type === "response")?.answer ?? "";
  const search = tools.findIndex(
    (e) => e.name === "paper_search" && e.result.includes("[p." + paper.page + "]"),
  );
  const onPage = (e) =>
    e.result.split(/(?=\[Page \d+\])/).find((s) => s.startsWith("[Page " + paper.page + "]"));
  let remaining = answer.replace(/\[Page \d+\]/gi, "");
  const ordered = paper.answers.every((term) => {
    const match = pattern(term).exec(remaining);
    if (!match) return false;
    remaining = remaining.slice(match.index + match[0].length);
    return true;
  });
  return {
    tools: search >= 0 && tools.slice(search + 1).some((e) => e.name === "paper_read" && onPage(e)),
    evidence: reads.some((e) => paper.answers.every((term) => contains(onPage(e) ?? "", term))),
    answer: ordered,
    citation: answer.includes("[Page " + paper.page + "]"),
  };
}

export function score(paper, stage, events) {
  const last = events.at(-1);
  const anchors = { total: 0, missing: [] };
  const checks = {
    accepted: last?.type === "acceptance" && last.ok === true,
    ...(stage === "agent" ? agentChecks : outlineChecks)(paper, events, anchors),
  };
  const values = Object.values(checks);
  const { total, missing } = anchors;
  const partial = missing.length ? (total - missing.length) / total : 0;
  return {
    score: Number(((100 * (values.filter(Boolean).length + partial)) / values.length).toFixed(2)),
    checks,
    total,
    missing,
  };
}

function outlineChecks(paper, events, stats) {
  const { missing } = stats;
  const outline = events.findLast((e) => e.type === "outline")?.outline;
  const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
  const nodes = flatten(outline?.sections ?? []);
  const pages = nodes.flatMap((n) => (n.anchors ?? []).map((a) => a.page));
  const normalize = (s) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  const source = new Map();
  for (const event of events.filter((e) => e.type === "request")) {
    for (const m of event.messages.filter((m) => m.role === "user")) {
      for (const [, page, body] of m.content.matchAll(/<<<PAGE (\d+)>>>([\s\S]*?)(?=<<<PAGE |$)/g))
        source.set(Number(page), normalize(body));
    }
  }
  const anchors = nodes.flatMap((n) => n.anchors ?? []);
  stats.total = anchors.length;
  for (const [index, a] of anchors.entries()) {
    const excerpt = a.figure ? a.caption : a.quote;
    if (!excerpt?.trim() || !source.get(a.page)?.includes(normalize(excerpt)))
      missing.push(index + 1 + "@p" + a.page);
  }
  const text = [outline?.oneLine, ...nodes.flatMap((n) => [n.title, n.summary])].join(" ");
  return {
    structure: Boolean(
      outline?.oneLine?.trim() &&
        nodes.length &&
        nodes.every((n) => n.title?.trim() && n.summary?.trim()),
    ),
    pages:
      pages.length > 0 && pages.every((p) => Number.isInteger(p) && p >= 1 && p <= paper.pages),
    quotes: anchors.length > 0 && missing.length === 0,
    topics: paper.topics.every((group) => group.split("|").some((term) => contains(text, term))),
  };
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidAnswers(items) {
  return Array.isArray(items) && items.length > 0 && items.every(isNonEmptyString);
}

function isValidTopics(items) {
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.every(
      (group) =>
        isNonEmptyString(group) && group.split("|").every((term) => isNonEmptyString(term)),
    )
  );
}

function manifest(dir) {
  const { papers, model, revision } = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (
    !model ||
    !revision ||
    !Array.isArray(papers) ||
    !papers.length ||
    new Set(papers.map((p) => p.id)).size !== papers.length ||
    papers.some(
      (p) =>
        !/^[\w-]+(?:\.[\w-]+)*$/.test(p.id) ||
        !isValidAnswers(p.answers) ||
        !isValidTopics(p.topics),
    )
  )
    throw new Error("无效的 manifest");
  return { papers: papers.sort((a, b) => a.id.localeCompare(b.id)), model, revision };
}

function readStage(dir, paper, stage) {
  let events = [];
  try {
    events = readFileSync(join(dir, paper.id, stage, "trace.jsonl"), "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    if (events.some((e) => e.stage && e.stage !== stage)) throw new Error("阶段不匹配");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const responses = events.filter((e) => e.type === "response");
  const tokens =
    responses.length && responses.every((e) => Number.isInteger(e.usage?.total_tokens))
      ? responses.reduce((sum, e) => sum + e.usage.total_tokens, 0)
      : "?";
  const steps = events.map((e, i) => i + 1 + "." + (e.name ?? e.type)).join(" ");
  const result = score(paper, stage, events);
  const missed = Object.keys(result.checks).filter((k) => !result.checks[k]);
  return {
    ...result,
    detail: [
      events.at(-1)?.code,
      result.total ? "原页匹配 " + (result.total - result.missing.length) + "/" + result.total : "",
      result.missing.length ? "引文未匹配 " + result.missing.join(",") : "",
      missed.length ? "失分 " + missed.join(",") : "通过",
      (events.at(-1)?.elapsedMs ?? "?") + "ms",
      tokens + " tokens",
      steps || "缺失",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

function delta(now, base) {
  const diff = Number((now - base).toFixed(2));
  return "Δ " + (diff >= 0 ? "+" : "") + diff;
}

function report(dir, baseDir) {
  if (!dir) throw new Error("node scripts/bench-score.mjs RUN [BASE]");
  const run = manifest(dir);
  const base = baseDir && manifest(baseDir);
  if (base && !isDeepStrictEqual(base.papers, run.papers))
    throw new Error("题集或评分条件不同，不可比");
  console.log("RUN", run.model, run.revision);
  if (base) console.log("BASE", base.model, base.revision);
  let total = 0,
    previous = 0;
  for (const paper of run.papers) {
    for (const stage of ["agent", "outline"]) {
      const row = readStage(dir, paper, stage);
      total += row.score;
      const before = base && readStage(baseDir, paper, stage);
      previous += before?.score ?? 0;
      console.log(
        paper.id,
        stage,
        row.score,
        before ? delta(row.score, before.score) : "",
        row.detail,
      );
      if (before) console.log("  BASE", before.score, before.detail);
    }
  }
  const count = run.papers.length * 2;
  console.log(
    "总分",
    Number((total / count).toFixed(2)),
    base ? delta(total / count, previous / count) : "",
  );
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    report(...process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
