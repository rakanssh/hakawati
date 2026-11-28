import {
  LogEntry,
  LogEntryRole,
  type StoryMemoryChapter,
} from "@/types/log.type";

// Older saves hold this as a failed reply's text.
export const FAILED_REPLY_PLACEHOLDER =
  "An error occurred while processing your request.";

export const MEMORY_CAP_SHARE = 0.3;
export const MAX_MEMORY_TEXT_LENGTH = 8000;

export function isFailedReplyPlaceholder(entry: LogEntry): boolean {
  return entry.error !== undefined && entry.text === FAILED_REPLY_PLACEHOLDER;
}

export function isEmptyNarrationEntry(entry: LogEntry): boolean {
  if (entry.role !== LogEntryRole.GM) return false;
  const text = entry.text.trim();
  return text === "" || text === "..." || isFailedReplyPlaceholder(entry);
}

export interface IndexedMemoryChapter {
  endEntryId: string;
  endIndex: number;
  fromId: string;
  startIndex: number;
  text: string;
  stale?: boolean;
  folded?: boolean;
}

export function readMemory(entry: {
  memory?: unknown;
}): StoryMemoryChapter | undefined {
  const raw = entry.memory;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.fromId !== "string" || !value.fromId.trim()) {
    return undefined;
  }
  if (typeof value.text !== "string" || !value.text.trim()) {
    return undefined;
  }
  return {
    fromId: value.fromId,
    text: value.text,
    ...(value.stale === true ? { stale: true } : {}),
    ...(value.folded === true ? { folded: true } : {}),
  };
}

export function sameMemory(
  a: StoryMemoryChapter | undefined,
  b: StoryMemoryChapter | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.fromId === b.fromId &&
    a.text === b.text &&
    Boolean(a.stale) === Boolean(b.stale) &&
    Boolean(a.folded) === Boolean(b.folded)
  );
}

export function cleanMemoryText(raw: string): string {
  let text = raw.trim();
  const fenced = /^```(?:\w+)?\s*([\s\S]*?)```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && /^#{1,6}\s+/.test(lines[0].trim())) {
    lines.shift();
  }
  return lines
    .join("\n")
    .trim()
    .replace(/\n{3,}/g, "\n\n")
    .slice(0, MAX_MEMORY_TEXT_LENGTH)
    .trim();
}

export function formatMemoryBlock(
  chapters: readonly Pick<StoryMemoryChapter, "text">[],
): string {
  const parts = chapters.map((chapter) => chapter.text.trim()).filter(Boolean);
  if (parts.length === 0) return "**Story so far:**";
  return `**Story so far:**\n\n${parts.join("\n\n")}`;
}

export function findEnclosingChapter(
  chapters: readonly IndexedMemoryChapter[],
  entryIndex: number,
): IndexedMemoryChapter | undefined {
  return chapters.find(
    (chapter) =>
      chapter.startIndex <= entryIndex && entryIndex <= chapter.endIndex,
  );
}

export interface MemoryWrite {
  entryId: string;
  next: StoryMemoryChapter | undefined;
  expected: StoryMemoryChapter | undefined;
}

export function canApplyMemoryWrite(
  entry: LogEntry,
  write: MemoryWrite,
): boolean {
  return sameMemory(readMemory(entry), write.expected);
}

export function toIndexedChapter(
  endEntryId: string,
  endIndex: number,
  startIndex: number,
  memory: StoryMemoryChapter,
): IndexedMemoryChapter {
  return {
    endEntryId,
    endIndex,
    fromId: memory.fromId,
    startIndex,
    text: memory.text,
    ...(memory.stale ? { stale: true } : {}),
    ...(memory.folded ? { folded: true } : {}),
  };
}

export interface AtomicLogBlock {
  startOffset: number;
  endOffset: number;
  entries: LogEntry[];
  hasNarration: boolean;
}

export function groupAtomicLogBlocks(
  log: readonly LogEntry[],
): AtomicLogBlock[] {
  const blocks: AtomicLogBlock[] = [];
  let i = 0;
  while (i < log.length) {
    const start = i;
    while (i < log.length && log[i].role === LogEntryRole.PLAYER) {
      i += 1;
    }
    let hasNarration = false;
    if (i < log.length && log[i].role === LogEntryRole.GM) {
      const chainKey = log[i].chainId ?? log[i].id;
      if (log[i].isStoryInput) {
        while (
          i < log.length &&
          log[i].role === LogEntryRole.GM &&
          log[i].isStoryInput &&
          (log[i].chainId ?? log[i].id) === chainKey
        ) {
          if (!isEmptyNarrationEntry(log[i])) hasNarration = true;
          i += 1;
        }
        if (
          i < log.length &&
          log[i].role === LogEntryRole.GM &&
          !log[i].isStoryInput &&
          (log[i].chainId ?? log[i].id) === chainKey
        ) {
          if (!isEmptyNarrationEntry(log[i])) hasNarration = true;
          i += 1;
        }
      } else {
        if (!isEmptyNarrationEntry(log[i])) hasNarration = true;
        i += 1;
      }
    }
    const end = i - 1;
    if (end >= start) {
      blocks.push({
        startOffset: start,
        endOffset: end,
        entries: log.slice(start, end + 1),
        hasNarration,
      });
    }
  }
  return blocks;
}

export function isMeaningfulTextChange(
  previousText: string,
  nextText: unknown,
): boolean {
  return (
    typeof nextText === "string" && nextText.trim() !== previousText.trim()
  );
}
