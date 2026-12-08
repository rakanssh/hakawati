import { searchLogText } from "@/repositories/tale.repository";
import { useTaleStore } from "@/store/useTaleStore";
import { revealPassage } from "@/lib/reveal-passage";
import { ensureIndexLoaded } from "./tale-log";

export const TALE_SEARCH_LIMIT = 500;
const ENTRIES_ABOVE_TARGET = 12;

export interface TaleSearchMatch {
  index: number;
  entryId: string;
}

export async function searchTale(
  query: string,
  limit = TALE_SEARCH_LIMIT,
): Promise<TaleSearchMatch[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const { id, log, oldestLoadedIndex } = useTaleStore.getState();
  const matches: TaleSearchMatch[] = [];
  for (let i = log.length - 1; i >= 0 && matches.length < limit; i -= 1) {
    if (log[i].text.toLowerCase().includes(needle)) {
      matches.push({ index: oldestLoadedIndex + i, entryId: log[i].id });
    }
  }
  if (matches.length >= limit || oldestLoadedIndex === 0) return matches;
  const older = await searchLogText(
    id,
    needle,
    oldestLoadedIndex,
    limit - matches.length,
  );
  return [
    ...matches,
    ...older.map(({ index, entry }) => ({ index, entryId: entry.id })),
  ];
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export async function goToLogEntry(
  target: TaleSearchMatch,
  options: { highlight?: string; signal?: AbortSignal } = {},
): Promise<boolean> {
  const taleId = useTaleStore.getState().id;
  if (!(await ensureIndexLoaded(target.index - ENTRIES_ABOVE_TARGET))) {
    return false;
  }
  for (let frame = 0; frame < 30; frame += 1) {
    const { id, log, oldestLoadedIndex } = useTaleStore.getState();
    if (id !== taleId || options.signal?.aborted) return false;
    const position = log.findIndex((entry) => entry.id === target.entryId);
    const start =
      position >= 0 ? position : Math.max(0, target.index - oldestLoadedIndex);
    for (const entry of log.slice(start, start + 20)) {
      if (
        revealPassage(entry.id, {
          behavior: "auto",
          highlight:
            entry.id === target.entryId ? options.highlight : undefined,
        })
      ) {
        return true;
      }
    }
    await nextFrame();
  }
  return false;
}
