export interface PredictionJob {
  result: Promise<string>;
  abort(): void;
}

interface Message {
  role: string;
  content?: string | readonly { type: string; text?: string }[];
}

export function userText(m: Message | undefined): string {
  if (typeof m?.content === "string") return m.content;
  return (m?.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
}

export function predictionInput(
  paper: Record<string, string>,
  messages: readonly Message[],
  prefix: string,
): string {
  const history = messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(-4)
    .map((m) => ({ role: m.role, text: userText(m).slice(-600) }))
    .filter((m) => m.text);
  return JSON.stringify({
    title: paper["title"]?.slice(0, 300),
    abstract: paper["abstract"]?.slice(0, 1200),
    history,
    prefix: prefix.slice(-500),
  });
}
