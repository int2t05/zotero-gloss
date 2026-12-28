export function fixtures(): Promise<{
  taskPrompt(id: string, replacement?: string): string;
  system: string;
  tools: {
    type: "function";
    function: { name: string; description: string; parameters: { type: "object" } };
  }[];
  cases: {
    id: string;
    system: string;
    user: string;
    expected: string[];
    forbidden?: string[];
    image?: boolean;
    json?: boolean;
    maxPages?: number;
    allowTools?: boolean;
    history?: unknown[];
  }[];
}>;
