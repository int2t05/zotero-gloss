export function score(
  paper: { page: number; pages: number; answers: string[]; topics: string[] },
  stage: "agent" | "outline",
  events: Record<string, unknown>[],
): {
  score: number;
  missing: string[];
  checks: Partial<
    Record<
      | "accepted"
      | "tools"
      | "answer"
      | "citation"
      | "evidence"
      | "structure"
      | "pages"
      | "topics"
      | "quotes",
      boolean
    >
  >;
};
