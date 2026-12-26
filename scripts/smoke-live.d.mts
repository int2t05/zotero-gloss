export function loadLiveConfig(
  options: {
    liveMode: "offline" | "auto" | "required";
    keep?: boolean;
    platform?: string;
    ci?: string;
  },
  read?: () => Promise<string | null>,
): Promise<
  | { skipped: true; detail: string }
  | { skipped: false; config: { apiKey: string; model: string; baseUrl: string } }
>;

export function archiveTrace(outDir: string, directory?: string): Promise<void>;
