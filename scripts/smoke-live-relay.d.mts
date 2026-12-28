export function redact(value: unknown, secrets: readonly string[]): string;

export function forward(
  upstream: Response,
  res: {
    writeHead(status: number, headers: Record<string, string>): unknown;
    write(chunk: string): unknown;
    end(chunk?: string): unknown;
  } | null,
  record: (event: Record<string, unknown>) => void,
  secrets: readonly string[],
): Promise<void>;

export function withLiveRelay<T>(
  ctx: {
    config: { apiKey: string; baseUrl: string; model: string };
    outDir: string;
    drainTimeoutMs?: number;
  },
  stage: "agent" | "outline",
  fn: (relay: {
    baseUrl: string;
    apiKey: string;
    record: (event: Record<string, unknown>) => void;
  }) => Promise<T>,
): Promise<T>;
