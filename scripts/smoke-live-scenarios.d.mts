import type { OutlineState, OutlineChange } from "../src/core/outline/outline";
import type { PaperOutline } from "../src/core/outline/outline-schema";
import type { PaperRef } from "../src/core/pdf/paper";
import type { withLiveRelay } from "./smoke-live-relay.mjs";

type Paper = { id: string; title: string; pages: number; question: string };
type Item = {
  attachmentID: number;
  parentID: number;
  itemKey: string;
  attachmentKey: string;
  libraryID: number;
};
type Settings = { getSettings(mode: "draft"): object; saveSettings(patch: object): unknown };
type Host = {
  Promise: { delay(ms: number): Promise<void> };
  Items: {
    get(id: number):
      | {
          key: string;
          libraryID: number;
          parentID?: number;
          getField(name: string): string;
          getNotes(): number[];
          getAnnotations(): { key: string }[];
        }
      | undefined;
  };
};
type TextBlock = { type: "text"; text: string };
export type SmokeMessage =
  | {
      role: "assistant";
      stopReason?: string;
      content: (TextBlock | { type: "toolCall"; id: string; name: string })[];
    }
  | { role: "toolResult"; toolCallId: string; isError?: boolean; content: TextBlock[] };
type Runtime = {
  agent: {
    state: {
      messages: SmokeMessage[];
      tools: {
        name: string;
        execute(call: string, args: { item_key?: string }, ...rest: unknown[]): unknown;
      }[];
    };
  };
  memory: { add(): void };
  send(question: string, attachments: never[], attachmentID: number): unknown;
  isStreaming: boolean;
  abort(): void;
  persistChain: Promise<void>;
};
type Agent = Settings & {
  sessions: {
    create(
      ref: PaperRef,
      options?: { activate?: boolean },
    ): { id: string } | Promise<{ id: string }>;
    rename(id: string, name: string): unknown;
    open(id: string): Runtime | Promise<Runtime>;
    remove(id: string): unknown;
  };
};
type Outline = Settings & {
  outline: {
    states: Map<string, OutlineState>;
    changes: { emit(change: OutlineChange): void };
    state(ref: PaperRef): OutlineState;
    generate(ref: PaperRef, force: boolean): void;
    cancel(ref: PaperRef): void;
    clear(ref: PaperRef): unknown;
    load(ref: PaperRef): OutlineState | Promise<OutlineState>;
  };
};
type Result = { events: Array<{ type: "outline"; outline: PaperOutline }>; code: string | null };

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
  createdItem: Item;
  paper?: Paper;
  zoteroEval(script: string, timeout: number): Promise<Result>;
};
export function runLiveAgent(ctx: Context): Promise<{ detail: string }>;
export function runLiveOutline(ctx: Context): Promise<{ detail: string }>;
