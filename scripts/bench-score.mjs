import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

function contains(text, term) {
  const literal = term.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    literal.length > 0 &&
    new RegExp(
      (/^\w/.test(term) ? "(?<!\\w)" : "") + literal + (/\w$/.test(term) ? "(?!\\w)" : ""),
      "i",
    ).test(text.replace(/\s+/g, " "))
  );
}

function agentChecks(paper, events) {
  const tools = events.filter((e) => e.type === "tool" && e.result);
  const reads = tools.filter((e) => e.name === "paper_read");
  const answer = events.findLast((e) => e.type === "response")?.answer ?? "";
  const covers = (text) => paper.answers.every((term) => contains(text, term));
  return {
    tools: reads.length > 0 && tools.some((e) => e.name === "paper_search"),
    evidence: covers(reads.map((e) => e.result).join(" ")),
    answer: covers(answer.replace(/\[Page \d+\]/gi, "")),
    citation: answer.includes("[Page " + paper.page + "]"),
  };
}

export function score(paper, stage, events) {
  const last = events.at(-1);
  const checks = {
    accepted: last?.type === "acceptance" && last.ok === true,
    ...(stage === "agent" ? agentChecks : outlineChecks)(paper, events),
  };
  const values = Object.values(checks);
  return { score: Math.round((100 * values.filter(Boolean).length) / values.length), checks };
}

function outlineChecks(paper, events) {
  const outline = events.findLast((e) => e.type === "outline")?.outline;
  const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
  const nodes = flatten(outline?.sections ?? []);
  const pages = nodes.flatMap((n) => (n.anchors ?? []).map((a) => a.page));
  const text = [outline?.oneLine, ...nodes.flatMap((n) => [n.title, n.summary])].join(" ");
  return {
    structure: Boolean(
      outline?.oneLine?.trim() &&
        nodes.length &&
        nodes.every((n) => n.title?.trim() && n.summary?.trim()),
    ),
    pages:
      pages.length > 0 && pages.every((p) => Number.isInteger(p) && p >= 1 && p <= paper.pages),
    topics: paper.topics.every((group) => group.split("|").some((term) => contains(text, term))),
  };
}

function manifest(dir) {
  const { papers, model, revision } = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (
    !model ||
    !revision ||
    !Array.isArray(papers) ||
    !papers.length ||
    new Set(papers.map((p) => p.id)).size !== papers.length ||
    papers.some((p) => !/^[-\w]+$/.test(p.id) || !p.answers?.length || !p.topics?.length)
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

if (import.meta.main) {
  try {
    report(...process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
