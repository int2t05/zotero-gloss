import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

try {
  const {
    values: { file, step },
  } = parseArgs({
    options: {
      file: { type: "string", default: "build/smoke/trace.jsonl" },
      step: { type: "string" },
    },
  });
  const events = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  if (step === undefined) {
    for (const [i, event] of events.entries())
      console.log(
        i + 1,
        event.time,
        event.stage,
        event.type,
        event.turn ? "turn=" + event.turn : "",
        event.requestId ? "req=" + event.requestId : "",
        event.name ?? event.finish ?? event.code ?? (event.ok ? "PASS" : ""),
        event.elapsedMs !== undefined ? event.elapsedMs + "ms" : "",
        event.usage?.total_tokens ? event.usage.total_tokens + " tokens" : "",
      );
  } else {
    if (!/^[1-9]\d*$/.test(step) || Number(step) > events.length) throw new Error();
    console.log(JSON.stringify(events[Number(step) - 1], null, 2));
  }
} catch {
  console.error("无法读取步骤，请检查 trace.jsonl 和参数 [--file PATH] [--step N]");
  process.exitCode = 1;
}
