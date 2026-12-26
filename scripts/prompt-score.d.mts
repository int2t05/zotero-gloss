export function evaluatePrompt(
  task: Record<string, unknown>,
  response: Record<string, unknown>,
): { checks: Record<string, boolean>; score: number };
