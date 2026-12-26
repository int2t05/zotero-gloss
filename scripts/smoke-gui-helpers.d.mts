export interface SmokeOptions {
  zoteroBin: string;
  benchmark?: boolean;
  keep: boolean;
  liveMode: "offline" | "auto" | "required";
  skipBuild: boolean;
  port: number;
  timeoutMs: number;
  outDir: string;
}

export interface ImageStats {
  width: number;
  height: number;
  uniqueColors: number;
  brightnessSpread: number;
  blackPixelRatio?: number;
  largestBlackBlockRatio?: number;
}

export interface SmokeScenarioResult {
  id: string;
  title: string;
  skipped?: boolean;
  passed: boolean;
  durationMs: number;
  detail?: string;
  error?: string;
  screenshot?: string;
  imageStats?: ImageStats;
}

export interface SmokeReport {
  timestamp: string;
  zoteroBin: string;
  port: number;
  passed: boolean;
  totalDurationMs: number;
  scenarios: SmokeScenarioResult[];
}

export interface LinuxWindowInfo {
  id: string;
  width: number;
  height: number;
  title: string;
}

export function parseSmokeArgs(
  argv: string[],
  env?: Record<string, string | undefined>,
): SmokeOptions;
export function pickXDisplay(existingNums?: number[], start?: number): string;
export function selectLinuxWindow(
  windows: LinuxWindowInfo[],
  titleContains?: string,
): LinuxWindowInfo | null;
export function parseXdotoolGeometry(output: string): { width: number; height: number };
export function generateSamplePdf(): Buffer;
export function buildSampleOutline(now?: number): {
  version: 1;
  kind: "research";
  oneLine: string;
  sections: Array<{
    key: string;
    id: string;
    title: string;
    summary: string;
    anchors: Array<{ page: number; quote?: string; comment?: string }>;
    children: unknown[];
  }>;
  relations: Array<{ from: string; to: string; type: string; label?: string }>;
  model: string;
  created: number;
};
export function buildSeededPrefs(opts: { port: number; dataDir: string }): string;
export function evaluateImageStats(stats: Partial<ImageStats> | null | undefined): {
  ok: boolean;
  reason: string;
};
export function escapeHtml(value: unknown): string;
export function renderSmokeReportHtml(report: SmokeReport): string;
