export interface LiveConfigOptions {
  liveMode: "offline" | "auto" | "required";
  keep?: boolean;
  platform?: string;
  ci?: string;
}

export type LiveConfigResult =
  | { skipped: true; detail: string }
  | { skipped: false; config: { apiKey: string; model: string; baseUrl: string } };

export function loadLiveConfig(
  options: LiveConfigOptions,
  read?: () => Promise<string | null>,
): Promise<LiveConfigResult>;

export function createLiveConfigResolver(
  options: LiveConfigOptions,
  load?: (options: LiveConfigOptions) => Promise<LiveConfigResult>,
): () => Promise<LiveConfigResult>;

export function archiveTrace(outDir: string, directory?: string): Promise<void>;
