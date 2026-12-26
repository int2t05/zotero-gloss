export function withLiveRelay<T>(
  ctx: { config: { apiKey: string; baseUrl: string; model: string }; outDir: string },
  stage: "agent" | "outline",
  fn: (relay: {
    baseUrl: string;
    apiKey: string;
    record: (event: Record<string, unknown>) => void;
  }) => Promise<T>,
): Promise<T>;
