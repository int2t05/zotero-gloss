export const toolCases: {
  id: string;
  tool: string;
  user: string;
  positive: boolean;
  args?: Record<string, unknown>;
  history?: {
    role: string;
    content: string | null;
    tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
    tool_call_id?: string;
  }[];
}[];
