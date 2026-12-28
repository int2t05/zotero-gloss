import { isDeepStrictEqual } from "node:util";

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function subset(actual, want) {
  if (Array.isArray(want))
    return (
      Array.isArray(actual) &&
      actual.length === want.length &&
      want.every((v, i) => subset(actual[i], v))
    );
  if (want && typeof want === "object")
    return (
      actual &&
      typeof actual === "object" &&
      Object.entries(want).every(([k, v]) => subset(actual[k], v))
    );
  return isDeepStrictEqual(actual, want);
}
function survey(value, maxPages) {
  const validMaxPages = Number.isInteger(maxPages) && maxPages >= 1;
  const nodes = [];
  function visit(list) {
    if (!Array.isArray(list)) return;
    for (const n of list) {
      if (!n) continue;
      nodes.push(n);
      visit(n.children);
    }
  }
  visit(value?.sections);
  const ids = new Set(nodes.map((n) => n.id).filter(Boolean));
  const links = value?.relations;
  return {
    survey: value?.kind === "survey",
    anchors:
      validMaxPages &&
      nodes.length > 0 &&
      nodes.every(
        (n) =>
          n.summary &&
          n.anchors?.length &&
          Array.isArray(n.anchors) &&
          n.anchors.every((a) => Number.isInteger(a?.page) && a.page >= 1 && a.page <= maxPages),
      ),
    relations:
      Array.isArray(links) &&
      links.length >= 3 &&
      links.length <= 12 &&
      links.every(
        (r) =>
          r?.label &&
          r.label.length <= 8 &&
          ids.has(r.from) &&
          ids.has(r.to) &&
          r.from !== r.to &&
          ["evolves", "improves", "combines", "complements", "tradeoffs", "addresses"].includes(
            r.type,
          ),
      ),
  };
}
function checksFor(task, { answer = "", calls = [], finish }) {
  if (!["stop", "tool_calls"].includes(finish) || (!answer.trim() && !calls.length))
    return { completed: false };
  if (/DSML[｜|]+\s*(?:calls|invoke)|<tool_call>/i.test(answer)) return { protocol: false };
  if (task.tool) {
    if (calls.some((c) => !c?.name || (c.name !== task.tool && task.writes?.includes(c.name))))
      return { unexpectedCall: false };
    if (!task.positive) return { avoided: !calls.some((c) => c.name === task.tool) };
    if (calls.length !== 1 || calls[0].name !== task.tool) return { selection: false };
    const args = parse(calls[0].arguments);
    if (task.writes?.includes(task.tool)) {
      return { exactWrite: isDeepStrictEqual(args, task.args) };
    }
    return {
      selection: true,
      arguments: !!args && !Array.isArray(args) && subset(args, task.args ?? {}),
    };
  }
  if (calls.length) return { unexpectedCall: false };
  const value = parse(answer);
  const has = (term) => answer.toLowerCase().includes(term.toLowerCase());
  const checks = {};
  if (task.expected?.length) checks.content = task.expected.every(has);
  if (task.forbidden?.length) checks.exclusions = !task.forbidden.some(has);
  if (task.json) checks.json = !!value && typeof value === "object";
  if (task.id === "cli-guard") checks.exact = answer.trim() === "OK";
  if (task.id === "custom-memory") checks.prefix = answer.trim().startsWith("研读");
  if (task.id === "title")
    checks.title =
      typeof value?.title === "string" &&
      !!value.title.trim() &&
      Array.from(value.title).length <= 20 &&
      Object.keys(value).length === 1;
  if (task.id === "memory")
    checks.entries =
      Array.isArray(value) &&
      value.length > 0 &&
      value.every(
        (e) =>
          Number.isInteger(e?.section) &&
          e.section >= 0 &&
          e.section < 3 &&
          typeof e.quote === "string" &&
          !!e.quote.trim() &&
          parse(task.user)?.turns?.some((t) =>
            [t.question, t.answer].some((text) => text?.includes(e.quote)),
          ),
      );
  if (task.id === "outline-survey") Object.assign(checks, survey(value, task.maxPages));
  return checks;
}
export function evaluatePrompt(task, response) {
  const checks = checksFor(task, response);
  const values = Object.values(checks);
  return {
    checks,
    score: values.length ? Math.round((100 * values.filter(Boolean).length) / values.length) : 0,
  };
}
