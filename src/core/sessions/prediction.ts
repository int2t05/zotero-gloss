import { messageText, type MessageWithContent } from "../../shared/message-text.ts";

export interface PredictionJob {
  result: Promise<string>;
  abort(): void;
}

interface Message extends MessageWithContent {
  role: string;
}

export function userText(m: Message | undefined): string {
  return messageText(m);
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
