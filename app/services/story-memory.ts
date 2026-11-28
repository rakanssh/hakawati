import { create } from "zustand";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { toast } from "sonner";
import { isAbortError } from "@/lib/errors";
import { getPromptComponentContent } from "@/lib/prompt-components";
import {
  cleanMemoryText,
  groupAtomicLogBlocks,
  MEMORY_CAP_SHARE,
  type IndexedMemoryChapter,
  type MemoryWrite,
} from "@/lib/story-memory";
import {
  applyStoryMemoryWrites,
  getLogEntries,
  getStoryMemoryChapters,
} from "@/repositories/tale.repository";
import { isTaleInPlay } from "@/services/open-tale-sync";
import { wakeSyncBackground } from "@/services/sync-wakeup";
import {
  countLogVerbatimTokens,
  countMemoryChapterTokens,
  countMemoryChaptersTotalTokens,
} from "@/services/llm/contextAssembly";
import {
  estimateHistoryBudget,
  storyMemoryEnabled,
} from "@/services/llm/memoryContext";
import {
  foldChaptersSummary,
  generateChapterSummary,
  MAX_CHUNK_INPUT_TOKENS,
  memoryChunkInputBudget,
} from "@/services/llm/memoryGenerator";
import { usePlayActivityStore } from "@/store/usePlayActivityStore";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";
import { LogEntry, type StoryMemoryChapter } from "@/types/log.type";
import { PromptComponentType } from "@/types/context.type";

export const MIN_VERBATIM_BLOCKS = 3;
export const TRIGGER_WATER = 0.9;
export const KEEP_WATER = 0.5;
const MIN_MANUAL_CHUNK_TOKENS = 200;
const EARLIER_CONTEXT_TOKEN_LIMIT = 1500;
const STALE_REDO_DEBOUNCE_MS = 1500;
const FAILURE_LIMIT = 3;
const COMPACT_HISTORY_BUDGET_THRESHOLD = 3000;
const DISMISSED_BANNER_STORAGE_KEY = "hakawati:story-memory-banner-dismissed";
const MAX_DISMISSED_BANNER_IDS = 200;

function readDismissedBannerIds(): Record<string, true> {
  try {
    const raw = globalThis.localStorage?.getItem(DISMISSED_BANNER_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return {};
    const result: Record<string, true> = {};
    for (const item of parsed) {
      if (typeof item === "string" && item) result[item] = true;
    }
    return result;
  } catch {
    return {};
  }
}

function writeDismissedBannerIds(ids: Record<string, true>): void {
  try {
    const list = Object.keys(ids).slice(-MAX_DISMISSED_BANNER_IDS);
    globalThis.localStorage?.setItem(
      DISMISSED_BANNER_STORAGE_KEY,
      JSON.stringify(list),
    );
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export type StoryMemoryActivity =
  | "idle"
  | "summarizing"
  | "redoing"
  | "folding"
  | "backfilling";

export interface StoryMemoryStatusState {
  taleId: string | null;
  activity: StoryMemoryActivity;
  targetEntryId: string | null;
  progress: { done: number; total: number } | null;
  dismissedBannerTaleIds: Record<string, true>;
  dismissBanner: (taleId: string) => void;
}

export const useStoryMemoryStatusStore = create<StoryMemoryStatusState>()(
  (set) => ({
    taleId: null,
    activity: "idle",
    targetEntryId: null,
    progress: null,
    dismissedBannerTaleIds: readDismissedBannerIds(),
    dismissBanner: (taleId) =>
      set((state) => {
        const next: Record<string, true> = {
          ...state.dismissedBannerTaleIds,
          [taleId]: true,
        };
        writeDismissedBannerIds(next);
        return { dismissedBannerTaleIds: next };
      }),
  }),
);

function setStatus(
  update: Pick<
    StoryMemoryStatusState,
    "taleId" | "activity" | "targetEntryId" | "progress"
  >,
) {
  useStoryMemoryStatusStore.setState(update);
}

function clearStatus() {
  setStatus({
    taleId: null,
    activity: "idle",
    targetEntryId: null,
    progress: null,
  });
}

export function isStoryMemoryBackfilling(taleId: string): boolean {
  const state = useStoryMemoryStatusStore.getState();
  return state.taleId === taleId && state.activity === "backfilling";
}

export interface MemoryIndexRange {
  startIndex: number;
  endExclusive: number;
}

export function findUnsummarizedEarlierGaps(
  chapters: readonly IndexedMemoryChapter[],
  oldestLoadedIndex: number,
): MemoryIndexRange[] {
  if (chapters.length === 0) {
    return oldestLoadedIndex > 0
      ? [{ startIndex: 0, endExclusive: oldestLoadedIndex }]
      : [];
  }
  const gaps: MemoryIndexRange[] = [];
  if (chapters[0].startIndex > 0) {
    gaps.push({ startIndex: 0, endExclusive: chapters[0].startIndex });
  }
  for (let i = 0; i < chapters.length - 1; i += 1) {
    const gapStart = chapters[i].endIndex + 1;
    if (gapStart < chapters[i + 1].startIndex) {
      gaps.push({
        startIndex: gapStart,
        endExclusive: chapters[i + 1].startIndex,
      });
    }
  }
  const afterLast = chapters[chapters.length - 1].endIndex + 1;
  if (afterLast < oldestLoadedIndex) {
    gaps.push({ startIndex: afterLast, endExclusive: oldestLoadedIndex });
  }
  return gaps;
}

export function hasUnsummarizedEarlierGap(
  chapters: readonly IndexedMemoryChapter[],
  oldestLoadedIndex: number,
): boolean {
  return findUnsummarizedEarlierGaps(chapters, oldestLoadedIndex).length > 0;
}

export interface CompactionPlan {
  entries: LogEntry[];
  fromId: string;
  endEntryId: string;
  startIndex: number;
  endIndex: number;
  earlierSummaries: string[];
  compact: boolean;
}

export interface FoldPlan {
  chapters: IndexedMemoryChapter[];
  target: IndexedMemoryChapter;
}

export interface EarlierChunkPlan {
  entries: LogEntry[];
  fromId: string;
  endEntryId: string;
  startIndex: number;
  endIndex: number;
}

function selectEarlierContext(
  chapters: readonly IndexedMemoryChapter[],
  beforeIndex: number,
  budget = EARLIER_CONTEXT_TOKEN_LIMIT,
): string[] {
  const picked: string[] = [];
  let tokens = 0;
  for (let i = chapters.length - 1; i >= 0; i -= 1) {
    const chapter = chapters[i];
    if (chapter.endIndex >= beforeIndex) continue;
    const cost = countMemoryChapterTokens(chapter.text);
    if (cost === 0) continue;
    if (tokens + cost > budget && picked.length > 0) break;
    picked.unshift(chapter.text);
    tokens += cost;
  }
  return picked;
}

function findAfterBoundaryOffset(
  log: readonly LogEntry[],
  oldestLoadedIndex: number,
  chapters: readonly IndexedMemoryChapter[],
): number {
  const lastChapter = chapters.at(-1);
  if (!lastChapter) return 0;
  for (let i = log.length - 1; i >= 0; i -= 1) {
    if (log[i].id === lastChapter.endEntryId) return i + 1;
  }
  if (lastChapter.endIndex < oldestLoadedIndex) return 0;
  return Math.min(log.length, lastChapter.endIndex - oldestLoadedIndex + 1);
}

export function planMemoryCompaction(input: {
  log: readonly LogEntry[];
  oldestLoadedIndex: number;
  chapters: readonly IndexedMemoryChapter[];
  historyBudget: number;
  share?: number;
  maxChunkTokens?: number;
  force?: boolean;
}): CompactionPlan | null {
  const {
    log,
    oldestLoadedIndex,
    chapters,
    historyBudget,
    share = MEMORY_CAP_SHARE,
    maxChunkTokens = MAX_CHUNK_INPUT_TOKENS,
    force = false,
  } = input;
  if (historyBudget <= 0 || log.length === 0) return null;

  const afterOffset = findAfterBoundaryOffset(log, oldestLoadedIndex, chapters);
  if (afterOffset >= log.length) return null;

  const afterEntries = log.slice(afterOffset);
  const blocks = groupAtomicLogBlocks(afterEntries);
  const narrationIndices: number[] = [];
  blocks.forEach((block, index) => {
    if (block.hasNarration) narrationIndices.push(index);
  });
  if (narrationIndices.length <= MIN_VERBATIM_BLOCKS) return null;

  const blockTokens = blocks.map((block) =>
    countLogVerbatimTokens(block.entries),
  );
  const verbatimTokens = blockTokens.reduce((sum, tokens) => sum + tokens, 0);

  const currentMemoryTokens = countMemoryChaptersTotalTokens(chapters);
  const memoryCap = Math.floor(share * historyBudget);
  const availableVerbatim = Math.max(
    0,
    historyBudget - Math.min(currentMemoryTokens, memoryCap),
  );

  if (!force && verbatimTokens <= TRIGGER_WATER * availableVerbatim) {
    return null;
  }

  const floorBlock =
    narrationIndices[narrationIndices.length - MIN_VERBATIM_BLOCKS];
  let kept = 0;
  let cutBlock = blocks.length;
  while (cutBlock > 0) {
    const tokens = blockTokens[cutBlock - 1];
    if (kept + tokens > KEEP_WATER * availableVerbatim) break;
    kept += tokens;
    cutBlock -= 1;
  }
  cutBlock = Math.min(cutBlock, floorBlock);
  while (cutBlock > 0 && !blocks[cutBlock - 1].hasNarration) {
    cutBlock -= 1;
  }
  if (cutBlock <= 0) return null;

  let startBlock = 0;
  let endBlock = cutBlock - 1;
  const totalCandidateTokens = blockTokens
    .slice(0, cutBlock)
    .reduce((sum, tokens) => sum + tokens, 0);

  if (totalCandidateTokens > maxChunkTokens) {
    if (chapters.length === 0) {
      let used = 0;
      startBlock = endBlock;
      while (startBlock >= 0) {
        const cost = blockTokens[startBlock];
        if (used > 0 && used + cost > maxChunkTokens) {
          startBlock += 1;
          break;
        }
        used += cost;
        if (startBlock === 0) break;
        startBlock -= 1;
      }
    } else {
      let used = 0;
      endBlock = 0;
      while (endBlock < cutBlock) {
        const cost = blockTokens[endBlock];
        if (used > 0 && used + cost > maxChunkTokens) {
          endBlock -= 1;
          break;
        }
        used += cost;
        if (endBlock === cutBlock - 1) break;
        endBlock += 1;
      }
      while (endBlock > startBlock && !blocks[endBlock].hasNarration) {
        endBlock -= 1;
      }
    }
  }

  const chosenTokens = blockTokens
    .slice(startBlock, endBlock + 1)
    .reduce((sum, tokens) => sum + tokens, 0);
  if (
    force &&
    chosenTokens < MIN_MANUAL_CHUNK_TOKENS &&
    verbatimTokens <= availableVerbatim
  ) {
    return null;
  }

  const startOffset = afterOffset + blocks[startBlock].startOffset;
  const endOffset = afterOffset + blocks[endBlock].endOffset;
  const entries = log.slice(startOffset, endOffset + 1);
  if (entries.length === 0) return null;

  const startIndex = oldestLoadedIndex + startOffset;
  const endIndex = oldestLoadedIndex + endOffset;
  return {
    entries,
    fromId: entries[0].id,
    endEntryId: entries[entries.length - 1].id,
    startIndex,
    endIndex,
    earlierSummaries: selectEarlierContext(chapters, startIndex),
    compact: historyBudget < COMPACT_HISTORY_BUDGET_THRESHOLD,
  };
}

export function planMemoryFold(
  chapters: readonly IndexedMemoryChapter[],
  historyBudget: number,
  share = MEMORY_CAP_SHARE,
): FoldPlan | null {
  if (chapters.length < 3 || historyBudget <= 0) return null;
  const cap = Math.floor(share * historyBudget);
  const totalTokens = countMemoryChaptersTotalTokens(chapters);
  if (totalTokens <= cap) return null;

  const maxFoldable = chapters.length - 2;
  const goal = Math.max(totalTokens - cap, Math.floor(totalTokens * 0.5));
  let runStart = 0;
  while (runStart < maxFoldable) {
    let runEnd = runStart + 1;
    while (
      runEnd < maxFoldable &&
      chapters[runEnd - 1].endIndex + 1 >= chapters[runEnd].startIndex
    ) {
      runEnd += 1;
    }
    if (runEnd - runStart >= 2) {
      let foldedTokens = 0;
      let count = 0;
      while (runStart + count < runEnd && (count < 2 || foldedTokens < goal)) {
        foldedTokens += countMemoryChapterTokens(
          chapters[runStart + count].text,
        );
        count += 1;
      }
      const slice = chapters.slice(runStart, runStart + count);
      return {
        chapters: slice,
        target: slice[slice.length - 1],
      };
    }
    runStart = runEnd;
  }
  return null;
}

export function planEarlierChunks(
  entries: readonly LogEntry[],
  baseIndex: number,
  maxChunkTokens: number,
): EarlierChunkPlan[] {
  const blocks = groupAtomicLogBlocks(entries);
  if (blocks.length === 0) return [];
  const blockTokens = blocks.map((block) =>
    countLogVerbatimTokens(block.entries),
  );
  const chunks: EarlierChunkPlan[] = [];
  let cursor = 0;

  while (cursor < blocks.length) {
    let used = 0;
    let end = cursor;
    while (end < blocks.length) {
      const cost = blockTokens[end];
      if (used > 0 && used + cost > maxChunkTokens) {
        end -= 1;
        break;
      }
      used += cost;
      if (end === blocks.length - 1) break;
      end += 1;
    }

    if (end < blocks.length - 1) {
      while (end > cursor && !blocks[end].hasNarration) {
        end -= 1;
      }
    }

    const startOffset = blocks[cursor].startOffset;
    const endOffset = blocks[end].endOffset;
    const slice = entries.slice(startOffset, endOffset + 1);
    const hasNarration = blocks
      .slice(cursor, end + 1)
      .some((block) => block.hasNarration);
    if (hasNarration) {
      chunks.push({
        entries: slice,
        fromId: slice[0].id,
        endEntryId: slice[slice.length - 1].id,
        startIndex: baseIndex + startOffset,
        endIndex: baseIndex + endOffset,
      });
    }
    cursor = end + 1;
  }
  return chunks;
}

export function shouldOfferCatchUpBanner(input: {
  taleId: string;
  log: readonly LogEntry[];
  oldestLoadedIndex: number;
  memoryChapters: readonly IndexedMemoryChapter[];
  storyMemory: boolean;
  helperConfigured: boolean;
  historyBudget: number;
}): boolean {
  if (!input.storyMemory || !input.helperConfigured) return false;
  if (input.historyBudget <= 0) return false;
  if (input.memoryChapters.length > 0) {
    return hasUnsummarizedEarlierGap(
      input.memoryChapters,
      input.oldestLoadedIndex,
    );
  }
  if (input.oldestLoadedIndex > 0) return true;

  const blocks = groupAtomicLogBlocks(input.log);
  const narrationCount = blocks.filter((block) => block.hasNarration).length;
  if (narrationCount <= MIN_VERBATIM_BLOCKS) return false;
  return (
    countLogVerbatimTokens(input.log) > TRIGGER_WATER * input.historyBudget
  );
}

interface ActiveJob {
  taleId: string;
  controller: AbortController;
  promise: Promise<void>;
  background: boolean;
}

let activeJob: ActiveJob | null = null;
let rerunTaleId: string | null = null;
let staleTimer: ReturnType<typeof setTimeout> | null = null;
const failures = new Map<string, number>();
const pausedTales = new Set<string>();

function isPlayBusy(): boolean {
  const activity = usePlayActivityStore.getState();
  return activity.narrating > 0 || activity.assistantWriting > 0;
}

function canRunBackground(taleId: string): boolean {
  if (!storyMemoryEnabled() || pausedTales.has(taleId)) return false;
  if (useTaleStore.getState().id !== taleId || !isTaleInPlay(taleId)) {
    return false;
  }
  if (isPlayBusy()) return false;
  return isModelRoleConfigured(useSettingsStore.getState().modelRoles.utility);
}

function canRunInteractive(taleId: string): boolean {
  if (useTaleStore.getState().id !== taleId || !isTaleInPlay(taleId)) {
    return false;
  }
  if (isPlayBusy()) return false;
  return isModelRoleConfigured(useSettingsStore.getState().modelRoles.utility);
}

function activePlot(): string | undefined {
  const { components } = useTaleStore.getState();
  return getPromptComponentContent(components, PromptComponentType.PLOT);
}

function stopOnConflict(controller: AbortController): () => void {
  const unsubActivity = usePlayActivityStore.subscribe((state) => {
    if (state.narrating > 0 || state.assistantWriting > 0) controller.abort();
  });
  const unsubSettings =
    typeof useSettingsStore.subscribe === "function"
      ? useSettingsStore.subscribe((state) => {
          if (state.storyMemory === false) controller.abort();
        })
      : () => undefined;
  return () => {
    unsubActivity();
    unsubSettings();
  };
}

function isQuietError(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    isAbortError(error) ||
    (error instanceof Error && error.message === "Tale not found")
  );
}

function recordBackgroundFailure(taleId: string, error: unknown): void {
  console.warn("Story memory failed:", error);
  const count = (failures.get(taleId) ?? 0) + 1;
  failures.set(taleId, count);
  if (count >= FAILURE_LIMIT) {
    pausedTales.add(taleId);
    const reason = error instanceof Error ? error.message : String(error);
    toast.error(
      i18n._(msg`Story compaction paused for this session: ${reason}`),
    );
  }
}

async function commitMemoryWrites(
  taleId: string,
  writes: MemoryWrite[],
  resolvedIndices: Map<string, { startIndex: number; endIndex: number }>,
  signal: AbortSignal,
  indexRange?: readonly [number, number],
): Promise<boolean> {
  if (signal.aborted || writes.length === 0) return false;
  const applied = await applyStoryMemoryWrites(taleId, writes, {
    canWrite: () =>
      !signal.aborted &&
      useTaleStore.getState().id === taleId &&
      isTaleInPlay(taleId),
    indexRange,
  });
  if (applied.length === 0) return false;
  const appliedSet = new Set(applied);
  useTaleStore.getState().applyMemoryWrites(
    writes.filter((write) => appliedSet.has(write.entryId)),
    resolvedIndices,
  );
  wakeSyncBackground();
  return true;
}

async function loadChapterEntries(
  taleId: string,
  chapter: IndexedMemoryChapter,
): Promise<LogEntry[]> {
  const state = useTaleStore.getState();
  if (
    state.id === taleId &&
    chapter.startIndex >= state.oldestLoadedIndex &&
    chapter.endIndex < state.oldestLoadedIndex + state.log.length
  ) {
    const startOffset = chapter.startIndex - state.oldestLoadedIndex;
    const endOffset = chapter.endIndex - state.oldestLoadedIndex;
    return state.log.slice(startOffset, endOffset + 1);
  }
  const count = Math.max(1, chapter.endIndex - chapter.startIndex + 1);
  return getLogEntries(taleId, chapter.startIndex, count);
}

async function executeRedoChapter(
  taleId: string,
  chapter: IndexedMemoryChapter,
  allChapters: readonly IndexedMemoryChapter[],
  signal: AbortSignal,
): Promise<boolean> {
  setStatus({
    taleId,
    activity: "redoing",
    targetEntryId: chapter.endEntryId,
    progress: null,
  });
  const entries = await loadChapterEntries(taleId, chapter);
  if (signal.aborted || entries.length === 0) return false;

  const historyBudget = estimateHistoryBudget(taleId);
  const maxTokens = memoryChunkInputBudget();
  let text: string;
  if (countLogVerbatimTokens(entries) <= maxTokens) {
    text = await generateChapterSummary(
      {
        plot: activePlot(),
        earlierSummaries: selectEarlierContext(allChapters, chapter.startIndex),
        entries,
        compact: historyBudget < COMPACT_HISTORY_BUDGET_THRESHOLD,
      },
      signal,
    );
  } else {
    const subChunks = planEarlierChunks(entries, chapter.startIndex, maxTokens);
    const subSummaries: string[] = [];
    for (const chunk of subChunks) {
      if (signal.aborted) return false;
      const summary = await generateChapterSummary(
        {
          plot: activePlot(),
          earlierSummaries: [
            ...selectEarlierContext(allChapters, chapter.startIndex),
            ...subSummaries.slice(-2),
          ],
          entries: chunk.entries,
        },
        signal,
      );
      subSummaries.push(summary);
    }
    if (signal.aborted || subSummaries.length === 0) return false;
    text =
      subSummaries.length === 1
        ? subSummaries[0]
        : await foldChaptersSummary(
            { plot: activePlot(), summaries: subSummaries },
            signal,
          );
  }

  const expected: StoryMemoryChapter = {
    fromId: chapter.fromId,
    text: chapter.text,
    ...(chapter.stale ? { stale: true } : {}),
    ...(chapter.folded ? { folded: true } : {}),
  };
  const next: StoryMemoryChapter = {
    fromId: entries[0].id,
    text,
    ...(chapter.folded ? { folded: true } : {}),
  };
  const write: MemoryWrite = {
    entryId: chapter.endEntryId,
    expected,
    next,
  };
  const indices = new Map([
    [
      chapter.endEntryId,
      { startIndex: chapter.startIndex, endIndex: chapter.endIndex },
    ],
  ]);
  return commitMemoryWrites(taleId, [write], indices, signal, [
    chapter.endIndex,
    chapter.endIndex,
  ]);
}

async function executeCompaction(
  taleId: string,
  plan: CompactionPlan,
  signal: AbortSignal,
): Promise<boolean> {
  setStatus({
    taleId,
    activity: "summarizing",
    targetEntryId: plan.endEntryId,
    progress: null,
  });
  const text = await generateChapterSummary(
    {
      plot: activePlot(),
      earlierSummaries: plan.earlierSummaries,
      entries: plan.entries,
      compact: plan.compact,
    },
    signal,
  );
  if (signal.aborted) return false;
  const write: MemoryWrite = {
    entryId: plan.endEntryId,
    expected: undefined,
    next: { fromId: plan.fromId, text },
  };
  const indices = new Map([
    [plan.endEntryId, { startIndex: plan.startIndex, endIndex: plan.endIndex }],
  ]);
  return commitMemoryWrites(taleId, [write], indices, signal, [
    plan.endIndex,
    plan.endIndex,
  ]);
}

async function executeFold(
  taleId: string,
  plan: FoldPlan,
  signal: AbortSignal,
  activity: "folding" | "backfilling" = "folding",
): Promise<boolean> {
  setStatus({
    taleId,
    activity,
    targetEntryId: plan.target.endEntryId,
    progress: null,
  });
  const text = await foldChaptersSummary(
    {
      plot: activePlot(),
      summaries: plan.chapters.map((chapter) => chapter.text),
    },
    signal,
  );
  if (signal.aborted) return false;

  const first = plan.chapters[0];
  const keepStale = plan.chapters.some((chapter) => chapter.stale);
  const writes: MemoryWrite[] = plan.chapters.map((chapter) => {
    const expected: StoryMemoryChapter = {
      fromId: chapter.fromId,
      text: chapter.text,
      ...(chapter.stale ? { stale: true } : {}),
      ...(chapter.folded ? { folded: true } : {}),
    };
    if (chapter.endEntryId === plan.target.endEntryId) {
      return {
        entryId: chapter.endEntryId,
        expected,
        next: {
          fromId: first.fromId,
          text,
          folded: true,
          ...(keepStale ? { stale: true } : {}),
        },
      };
    }
    return { entryId: chapter.endEntryId, expected, next: undefined };
  });
  const indices = new Map([
    [
      plan.target.endEntryId,
      { startIndex: first.startIndex, endIndex: plan.target.endIndex },
    ],
  ]);
  return commitMemoryWrites(taleId, writes, indices, signal, [
    first.endIndex,
    plan.target.endIndex,
  ]);
}

async function runSerialized<T>(
  taleId: string,
  options: { background: boolean },
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  if (activeJob) {
    if (options.background) {
      rerunTaleId = taleId;
      return undefined;
    }
    activeJob.controller.abort();
    await activeJob.promise.catch(() => undefined);
  }

  const controller = new AbortController();
  const unsubscribe = stopOnConflict(controller);
  let outcome: T | undefined;

  const run = (async () => {
    try {
      outcome = await task(controller.signal);
    } finally {
      unsubscribe();
      clearStatus();
      if (activeJob?.controller === controller) activeJob = null;
      const next = rerunTaleId;
      rerunTaleId = null;
      if (next) scheduleStoryMemory(next);
    }
  })();

  activeJob = {
    taleId,
    controller,
    promise: run.catch(() => undefined),
    background: options.background,
  };
  await run;
  return outcome;
}

async function runBackgroundPass(
  taleId: string,
  signal: AbortSignal,
): Promise<void> {
  if (!canRunBackground(taleId)) return;
  const state = useTaleStore.getState();
  const historyBudget = estimateHistoryBudget(taleId);

  const staleChapter = [...state.memoryChapters]
    .reverse()
    .find((chapter) => chapter.stale && !chapter.folded);
  if (staleChapter) {
    await executeRedoChapter(
      taleId,
      staleChapter,
      state.memoryChapters,
      signal,
    );
    failures.delete(taleId);
    return;
  }

  const compaction = planMemoryCompaction({
    log: state.log,
    oldestLoadedIndex: state.oldestLoadedIndex,
    chapters: state.memoryChapters,
    historyBudget,
    maxChunkTokens: memoryChunkInputBudget(),
  });
  if (compaction) {
    await executeCompaction(taleId, compaction, signal);
    failures.delete(taleId);
    return;
  }

  const fold = planMemoryFold(state.memoryChapters, historyBudget);
  if (fold) {
    await executeFold(taleId, fold, signal);
    failures.delete(taleId);
  }
}

export function scheduleStoryMemory(taleId: string): void {
  if (!canRunBackground(taleId)) return;
  void runSerialized(taleId, { background: true }, async (signal) => {
    try {
      await runBackgroundPass(taleId, signal);
    } catch (error) {
      if (!isQuietError(error, signal)) recordBackgroundFailure(taleId, error);
    }
  });
}

export function scheduleStaleMemoryRedo(taleId: string): void {
  if (!canRunBackground(taleId)) return;
  if (staleTimer) clearTimeout(staleTimer);
  staleTimer = setTimeout(() => {
    staleTimer = null;
    if (!canRunBackground(taleId)) return;
    scheduleStoryMemory(taleId);
  }, STALE_REDO_DEBOUNCE_MS);
}

export async function summarizeNow(taleId: string): Promise<boolean> {
  if (!canRunInteractive(taleId)) return false;
  pausedTales.delete(taleId);
  failures.delete(taleId);
  const result = await runSerialized(
    taleId,
    { background: false },
    async (signal) => {
      try {
        const state = useTaleStore.getState();
        const historyBudget = estimateHistoryBudget(taleId);
        const plan = planMemoryCompaction({
          log: state.log,
          oldestLoadedIndex: state.oldestLoadedIndex,
          chapters: state.memoryChapters,
          historyBudget,
          maxChunkTokens: memoryChunkInputBudget(),
          force: true,
        });
        if (!plan) return false;
        return await executeCompaction(taleId, plan, signal);
      } catch (error) {
        if (signal.aborted) return false;
        throw error;
      }
    },
  );
  return Boolean(result);
}

function computeBackfillTailCutExclusive(
  log: readonly LogEntry[],
  oldestLoadedIndex: number,
  historyBudget: number,
  existingChapters: readonly IndexedMemoryChapter[],
): number {
  const currentMemoryTokens = countMemoryChaptersTotalTokens(existingChapters);
  const memoryCap = Math.floor(MEMORY_CAP_SHARE * historyBudget);
  const availableVerbatim = Math.max(
    0,
    historyBudget - Math.min(currentMemoryTokens, memoryCap),
  );
  const blocks = groupAtomicLogBlocks(log);
  const narrationIndices: number[] = [];
  blocks.forEach((block, index) => {
    if (block.hasNarration) narrationIndices.push(index);
  });
  if (narrationIndices.length <= MIN_VERBATIM_BLOCKS) {
    return oldestLoadedIndex;
  }
  const floorBlock =
    narrationIndices[narrationIndices.length - MIN_VERBATIM_BLOCKS];
  let kept = 0;
  let cutBlock = blocks.length;
  while (cutBlock > 0) {
    const tokens = countLogVerbatimTokens(blocks[cutBlock - 1].entries);
    if (kept + tokens > KEEP_WATER * availableVerbatim) break;
    kept += tokens;
    cutBlock -= 1;
  }
  cutBlock = Math.min(cutBlock, floorBlock);
  while (cutBlock > 0 && !blocks[cutBlock - 1].hasNarration) {
    cutBlock -= 1;
  }
  return cutBlock > 0
    ? oldestLoadedIndex + blocks[cutBlock - 1].endOffset + 1
    : oldestLoadedIndex;
}

export async function summarizeEarlier(taleId: string): Promise<boolean> {
  if (!canRunInteractive(taleId)) return false;
  pausedTales.delete(taleId);
  failures.delete(taleId);

  const result = await runSerialized(
    taleId,
    { background: false },
    async (signal) => {
      setStatus({
        taleId,
        activity: "backfilling",
        targetEntryId: null,
        progress: null,
      });
      const state = useTaleStore.getState();
      const historyBudget = estimateHistoryBudget(taleId);
      const maxTokens = memoryChunkInputBudget();
      const existingChapters =
        state.memoryChapters.length > 0
          ? state.memoryChapters
          : await getStoryMemoryChapters(taleId);
      if (signal.aborted) return false;

      let ranges: MemoryIndexRange[];
      if (existingChapters.length === 0) {
        const tailCut = computeBackfillTailCutExclusive(
          state.log,
          state.oldestLoadedIndex,
          historyBudget,
          [],
        );
        ranges = tailCut > 0 ? [{ startIndex: 0, endExclusive: tailCut }] : [];
      } else {
        ranges = findUnsummarizedEarlierGaps(
          existingChapters,
          state.oldestLoadedIndex,
        );
        const lastGap = ranges.at(-1);
        const lastChapter = existingChapters[existingChapters.length - 1];
        if (lastGap && lastGap.startIndex > lastChapter.endIndex) {
          const tailCut = computeBackfillTailCutExclusive(
            state.log,
            state.oldestLoadedIndex,
            historyBudget,
            existingChapters,
          );
          if (tailCut > lastGap.endExclusive) {
            lastGap.endExclusive = tailCut;
          }
        }
      }

      if (ranges.length === 0) return false;

      const chunks: EarlierChunkPlan[] = [];
      for (const range of ranges) {
        if (signal.aborted) return false;
        const count = range.endExclusive - range.startIndex;
        if (count <= 0) continue;
        const earlierEntries = await getLogEntries(
          taleId,
          range.startIndex,
          count,
        );
        if (signal.aborted) return false;
        if (earlierEntries.length === 0) continue;
        chunks.push(
          ...planEarlierChunks(earlierEntries, range.startIndex, maxTokens),
        );
      }
      if (chunks.length === 0) return false;

      let wroteAny = false;
      try {
        for (let i = 0; i < chunks.length; i += 1) {
          if (signal.aborted) break;
          const chunk = chunks[i];
          setStatus({
            taleId,
            activity: "backfilling",
            targetEntryId: chunk.endEntryId,
            progress: { done: i + 1, total: chunks.length },
          });
          const text = await generateChapterSummary(
            {
              plot: activePlot(),
              earlierSummaries: selectEarlierContext(
                useTaleStore.getState().memoryChapters,
                chunk.startIndex,
              ),
              entries: chunk.entries,
              compact: historyBudget < COMPACT_HISTORY_BUDGET_THRESHOLD,
            },
            signal,
          );
          if (signal.aborted) break;
          const write: MemoryWrite = {
            entryId: chunk.endEntryId,
            expected: undefined,
            next: { fromId: chunk.fromId, text },
          };
          const indices = new Map([
            [
              chunk.endEntryId,
              { startIndex: chunk.startIndex, endIndex: chunk.endIndex },
            ],
          ]);
          const applied = await commitMemoryWrites(
            taleId,
            [write],
            indices,
            signal,
            [chunk.endIndex, chunk.endIndex],
          );
          if (applied) {
            wroteAny = true;
          }
        }

        while (!signal.aborted) {
          const latestChapters = useTaleStore.getState().memoryChapters;
          const fold = planMemoryFold(latestChapters, historyBudget);
          if (!fold) break;
          const folded = await executeFold(taleId, fold, signal, "backfilling");
          if (!folded) break;
        }
      } catch (error) {
        if (signal.aborted) return wroteAny;
        throw error;
      }

      return wroteAny;
    },
  );
  return Boolean(result);
}

export async function redoMemoryChapter(
  taleId: string,
  endEntryId: string,
): Promise<boolean> {
  if (!canRunInteractive(taleId)) return false;
  pausedTales.delete(taleId);
  failures.delete(taleId);
  const result = await runSerialized(
    taleId,
    { background: false },
    async (signal) => {
      try {
        const chapters = useTaleStore.getState().memoryChapters;
        const target = chapters.find(
          (chapter) => chapter.endEntryId === endEntryId,
        );
        if (!target) return false;
        return await executeRedoChapter(taleId, target, chapters, signal);
      } catch (error) {
        if (signal.aborted) return false;
        throw error;
      }
    },
  );
  return Boolean(result);
}

export async function editMemoryChapter(
  taleId: string,
  endEntryId: string,
  rawText: string,
): Promise<boolean> {
  const text = cleanMemoryText(rawText);
  if (!text) return false;
  const chapter = useTaleStore
    .getState()
    .memoryChapters.find((item) => item.endEntryId === endEntryId);
  if (!chapter) return false;
  const expected: StoryMemoryChapter = {
    fromId: chapter.fromId,
    text: chapter.text,
    ...(chapter.stale ? { stale: true } : {}),
    ...(chapter.folded ? { folded: true } : {}),
  };
  const next: StoryMemoryChapter = {
    fromId: chapter.fromId,
    text,
    ...(chapter.folded ? { folded: true } : {}),
  };
  const write: MemoryWrite = { entryId: endEntryId, expected, next };
  const indices = new Map([
    [
      endEntryId,
      { startIndex: chapter.startIndex, endIndex: chapter.endIndex },
    ],
  ]);
  const controller = new AbortController();
  return commitMemoryWrites(taleId, [write], indices, controller.signal, [
    chapter.endIndex,
    chapter.endIndex,
  ]);
}

export async function clearStoryMemory(taleId: string): Promise<boolean> {
  const result = await runSerialized(
    taleId,
    { background: false },
    async (signal) => {
      const chapters = useTaleStore.getState().memoryChapters;
      if (chapters.length === 0) return false;
      const writes: MemoryWrite[] = chapters.map((chapter) => ({
        entryId: chapter.endEntryId,
        expected: {
          fromId: chapter.fromId,
          text: chapter.text,
          ...(chapter.stale ? { stale: true } : {}),
          ...(chapter.folded ? { folded: true } : {}),
        },
        next: undefined,
      }));
      return commitMemoryWrites(taleId, writes, new Map(), signal);
    },
  );
  return Boolean(result);
}

export function stopStoryMemoryJob(): void {
  if (staleTimer) {
    clearTimeout(staleTimer);
    staleTimer = null;
  }
  activeJob?.controller.abort();
  rerunTaleId = null;
}

export function cancelStoryMemory(): void {
  stopStoryMemoryJob();
  failures.clear();
  pausedTales.clear();
  clearStatus();
}
