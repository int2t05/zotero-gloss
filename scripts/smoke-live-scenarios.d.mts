import type { withLiveRelay } from "./smoke-live-relay.mjs";

type Paper = { id: string; title: string; pages: number; question: string };
type Item = {
  attachmentID?: number;
  parentID?: number;
  itemKey?: string;
  attachmentKey?: string;
  libraryID?: number;
};
type Settings = { getSettings(mode: "draft"): object; saveSettings(patch: object): unknown };
type Host = {
  Items: { get(id: number | undefined): { getField(name: string): string } | undefined };
};
type Agent = Settings & {
  sessions: {
    create(ref: object, options: { activate: false }): { id: string } | Promise<{ id: string }>;
    rename(id: string, name: string): unknown;
    open(id: string): object;
    remove(id: string): unknown;
  };
};
type Outline = Settings & {
  outline: {
    states: Map<unknown, unknown>;
    state(ref: object): object;
    generate(ref: object, force: boolean): unknown;
    clear(ref: object): unknown;
    load?(ref: object): unknown;
  };
};
type Result = { events: Array<{ type: "outline"; outline: object }>; code: string | null };

export function hasPageTwo(answer: string): boolean;
export function runInZotero(
  ...args: [
    ...([Agent, Host, "agent"] | [Outline, Host, "outline"]),
    item: Item & { paper?: Paper },
    patch: Record<string, unknown>,
    marker?: string,
    allowed?: readonly string[],
    checkPage?: typeof hasPageTwo,
  ]
): Promise<Result>;

type Context = Parameters<typeof withLiveRelay>[0] & {
  createdItem: Required<Item>;
  paper?: Paper;
  zoteroEval(script: string, timeout: number): Promise<Result>;
};
export function runLiveAgent(ctx: Context): Promise<{ detail: string }>;
export function runLiveOutline(ctx: Context): Promise<{ detail: string }>;
