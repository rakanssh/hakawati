import type { Item } from "./item.type";
import type { Stat } from "./stats.type";

export interface LLMAction {
  type:
    | "MODIFY_STAT"
    | "ADD_TO_INVENTORY"
    | "REMOVE_FROM_INVENTORY"
    | "ADD_TO_STATS";
  payload: {
    name?: string;
    value?: number;
    item?: string;
    description?: string;
  };
}

export type LogActionState = { stats: Stat[]; inventory: Item[] };

export enum LogEntryMode {
  SAY = "say",
  DO = "do",
  STORY = "story",
  DIRECT = "direct",
  CONTINUE = "continue",
}

export enum LogEntryRole {
  PLAYER = "player",
  GM = "gm",
}

export type StoryMemoryChapter = {
  fromId: string;
  text: string;
  stale?: boolean;
  folded?: boolean;
};

export type LogEntry = {
  id: string;
  role: LogEntryRole;
  mode?: LogEntryMode;
  text: string;
  thinking?: string;
  isActionError?: boolean;
  actions?: LLMAction[];
  actionState?: { before: LogActionState; after: LogActionState };
  chainId?: string;
  /** A passage the player wrote with Story, saved as GM narration. */
  isStoryInput?: boolean;
  /** Optional 1–100 dice roll attached to a Story entry (kept out of prose). */
  roll?: number;
  /** Why the reply failed, or `true` without a reason. Older saves may hold `{}`. */
  error?: unknown;
  /** Prose summary of the story stretch ending at this passage (inclusive). */
  memory?: StoryMemoryChapter;
};
