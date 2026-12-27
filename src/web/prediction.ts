import type { PredictionJob } from "../core/sessions/prediction";

export type Predict = (prefix: string) => PredictionJob | null;

export function schedulePrediction(
  prefix: string,
  start: Predict,
  show: (suffix: string) => void,
): () => void {
  let job: PredictionJob | null = null;
  let stopped = false;
  const timer = prefix.trim()
    ? setTimeout(async () => {
        try {
          job = start(prefix);
          if (!job) return;
          const text = (await job.result).split(/[\r\n]/, 1)[0]?.trimEnd() ?? "";
          const suffix = text.startsWith(prefix) ? text.slice(prefix.length) : text;
          if (!stopped && suffix.trim() && suffix.length <= 120) show(suffix);
        } catch {
          // 补全不可用时保留普通输入。
        }
      }, 600)
    : undefined;
  return () => {
    stopped = true;
    clearTimeout(timer);
    job?.abort();
  };
}
