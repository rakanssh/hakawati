import { getActiveContinuePrompt } from "@/prompts";
import {
  formatMemoryBlock,
  MEMORY_CAP_SHARE,
  type IndexedMemoryChapter,
} from "@/lib/story-memory";
import { ensureLogEntriesLoaded } from "@/services/tale-log";
import { StoryCard } from "@/types";
import { LogEntry, LogEntryMode, LogEntryRole } from "@/types/log.type";
import { ChatMessage } from "./schema";
import { countMessageTokens, countTokens } from "./tokenCounter";

const DEFAULT_DESIRED_LOG_ENTRIES = 100;

interface ContextWindowStore {
  log: LogEntry[];
  oldestLoadedIndex: number;
  totalLogCount: number;
}

type MergedMessage = {
  role: "user" | "assistant";
  content: string;
  chainKey?: string;
  firstEntry: LogEntry;
};

export interface StoryMemoryContextOptions {
  chapters: readonly IndexedMemoryChapter[];
  share: number;
  oldestLoadedIndex?: number;
}

export interface StoryMemoryContextReport {
  historyBudget: number;
  usedMemoryTokens: number;
  verbatimTokensAfterBoundary: number;
  activeChapterCount: number;
}

export interface ContextAssemblyCardBreakdown {
  id: string;
  title: string;
  isPinned: boolean;
  tokens: number;
}

export interface ContextAssemblyChapterBreakdown {
  endEntryId: string;
  partNumber: number;
  folded: boolean;
  stale: boolean;
  tokens: number;
}

export interface ContextAssemblyBreakdown {
  storyBookTokens: number;
  includedCards: ContextAssemblyCardBreakdown[];
  memoryTokens: number;
  includedChapters: ContextAssemblyChapterBreakdown[];
  totalChapterCount: number;
  expandedChapterCount: number;
  droppedChapterCount: number;
  verbatimTokens: number;
  verbatimMessageCount: number;
  trimmedHistory: boolean;
}

export interface AssembleContextMessagesParams {
  log: LogEntry[];
  storyCards: StoryCard[];
  requiredMeta: ChatMessage[];
  lateMeta?: ChatMessage[];
  userMessage: ChatMessage;
  currentText?: string;
  promptBudget: number;
  includeLogEntry?: (entry: LogEntry) => boolean;
  onRequiredTokensExceeded?: (requiredTokens: number) => void;
  onRequiredWithPinnedExceeded?: (requiredTokens: number) => void;
  onNoHistoryIncluded?: () => void;
  memory?: StoryMemoryContextOptions;
  includeBreakdown?: boolean;
}

export interface AssembleContextMessagesResult {
  messages: ChatMessage[];
  usedTokens: number;
  memory?: StoryMemoryContextReport;
  breakdown?: ContextAssemblyBreakdown;
}

export async function ensureDesiredLogEntriesLoaded(
  getStore: () => ContextWindowStore,
  desiredEntries = DEFAULT_DESIRED_LOG_ENTRIES,
): Promise<LogEntry[]> {
  const store = getStore();
  if (
    store.log.length < desiredEntries &&
    store.oldestLoadedIndex > 0 &&
    store.totalLogCount > store.log.length
  ) {
    await ensureLogEntriesLoaded(desiredEntries);
  }
  return getStore().log;
}

export function injectMode(text: string, mode?: LogEntryMode): string {
  if (mode === LogEntryMode.DIRECT) return `[Director's Note: ${text}]`;
  if (mode === LogEntryMode.STORY) return text;
  if (mode === LogEntryMode.DO) return `Action: ${text}`;
  if (mode === LogEntryMode.SAY) return `You say: "${text}"`;
  if (mode === LogEntryMode.CONTINUE) return getActiveContinuePrompt();
  return text;
}

// Per message, not per entry: a GM chain's joined text tokenizes differently.
const historyTokenCache = new WeakMap<
  LogEntry,
  Pick<MergedMessage, "role" | "content"> & { tokens: number }
>();

function getHistoryMessageTokens(message: MergedMessage): number {
  const cached = historyTokenCache.get(message.firstEntry);
  if (cached?.role === message.role && cached.content === message.content) {
    return cached.tokens;
  }

  const tokens = countMessageTokens([
    { role: message.role, content: message.content },
  ]);
  historyTokenCache.set(message.firstEntry, {
    role: message.role,
    content: message.content,
    tokens,
  });
  return tokens;
}

function collectCardsForText(
  text: string,
  storyCards: StoryCard[],
): StoryCard[] {
  const matched: StoryCard[] = [];
  const lcText = text.toLowerCase();

  for (const card of storyCards) {
    if (card.isPinned) continue;

    if (
      card.triggers.some(
        (trigger) => trigger && lcText.includes(trigger.toLowerCase()),
      )
    ) {
      if (!matched.find((existing) => existing.id === card.id)) {
        matched.push(card);
      }
    }
  }

  return matched;
}

function buildStoryBookPrompt(cards: StoryCard[]): string {
  if (!cards.length) return "";

  let output = "**StoryBook:**\n";
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    output += `\n${i + 1}. ${card.title}\n${card.content}\n`;
  }

  return output;
}

function countStoryBookTokens(cards: StoryCard[]): number {
  const content = buildStoryBookPrompt(cards);
  return content ? countMessageTokens([{ role: "system", content }]) : 0;
}

function mergeLogEntries(log: readonly LogEntry[]): MergedMessage[] {
  const merged: MergedMessage[] = [];

  for (const entry of log) {
    const content = injectMode(entry.text, entry.mode);

    if (entry.role === LogEntryRole.GM) {
      const chainKey = entry.chainId ?? entry.id;
      const last = merged[merged.length - 1];

      if (last && last.role === "assistant" && last.chainKey === chainKey) {
        last.content += content;
      } else {
        merged.push({
          role: "assistant",
          content,
          chainKey,
          firstEntry: entry,
        });
      }
    } else {
      merged.push({
        role: "user",
        content,
        firstEntry: entry,
      });
    }
  }

  return merged;
}

function isEmptyMergedMessage(message: MergedMessage): boolean {
  return (
    message.role === "assistant" &&
    (message.content === "..." || message.content.trim() === "")
  );
}

const memoryTokenCache = new Map<string, number>();
const MEMORY_TOKEN_CACHE_LIMIT = 5_000;

export function countMemoryChapterTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let tokens = memoryTokenCache.get(trimmed);
  if (tokens === undefined) {
    tokens = countTokens(trimmed) + 2;
    if (memoryTokenCache.size >= MEMORY_TOKEN_CACHE_LIMIT) {
      memoryTokenCache.clear();
    }
    memoryTokenCache.set(trimmed, tokens);
  }
  return tokens;
}

let memoryBlockOverhead: number | undefined;
export function getMemoryBlockOverhead(): number {
  memoryBlockOverhead ??= countMessageTokens([
    { role: "system", content: formatMemoryBlock([]) },
  ]);
  return memoryBlockOverhead;
}

export function countLogVerbatimTokens(log: readonly LogEntry[]): number {
  let tokens = 0;
  for (const message of mergeLogEntries(log)) {
    if (isEmptyMergedMessage(message)) continue;
    tokens += getHistoryMessageTokens(message);
  }
  return tokens;
}

export function countMemoryChaptersTotalTokens(
  chapters: readonly Pick<IndexedMemoryChapter, "text">[],
): number {
  let tokens = 0;
  let count = 0;
  for (const chapter of chapters) {
    const cost = countMemoryChapterTokens(chapter.text);
    if (cost > 0) {
      tokens += cost;
      count += 1;
    }
  }
  return count > 0 ? getMemoryBlockOverhead() + tokens : 0;
}

interface BaseCards {
  requiredTokens: number;
  requiredWithPinned: number;
  includedCardIds: Set<string>;
  includedCards: StoryCard[];
  storyBookTokens: number;
}

function selectBaseCards(params: AssembleContextMessagesParams): BaseCards {
  const {
    storyCards,
    requiredMeta,
    lateMeta = [],
    userMessage,
    currentText,
    promptBudget,
  } = params;

  const requiredTokens = countMessageTokens([
    ...requiredMeta,
    ...lateMeta,
    userMessage,
  ]);

  const pinnedCards = storyCards.filter((card) => card.isPinned);
  const includedCardIds = new Set<string>(pinnedCards.map((card) => card.id));
  const requiredWithPinned = requiredTokens + countStoryBookTokens(pinnedCards);

  let includedCards = storyCards.filter((card) => includedCardIds.has(card.id));
  let storyBookTokens = countStoryBookTokens(includedCards);

  const currentCards = currentText
    ? collectCardsForText(currentText, storyCards).filter(
        (card) => !includedCardIds.has(card.id),
      )
    : [];
  if (
    currentCards.length > 0 &&
    requiredTokens +
      countStoryBookTokens([...includedCards, ...currentCards]) <=
      promptBudget
  ) {
    currentCards.forEach((card) => includedCardIds.add(card.id));
    includedCards = storyCards.filter((card) => includedCardIds.has(card.id));
    storyBookTokens = countStoryBookTokens(includedCards);
  }

  return {
    requiredTokens,
    requiredWithPinned,
    includedCardIds,
    includedCards,
    storyBookTokens,
  };
}

function summarizeIncludedCards(
  cards: readonly StoryCard[],
): ContextAssemblyCardBreakdown[] {
  return cards.map((card) => ({
    id: card.id,
    title: card.title,
    isPinned: Boolean(card.isPinned),
    tokens: countTokens(`${card.title}\n${card.content}`),
  }));
}

interface HistoryAssembly extends AssembleContextMessagesResult {
  hitTokenLimit: boolean;
  historyCount: number;
  verbatimTokensAfterBoundary: number;
  usedMemoryTokens: number;
  activeChapterCount: number;
}

function countSliceEntryUnitTokens(
  slice: readonly LogEntry[],
  alreadyHasTokens: boolean,
): number {
  let tokens = 0;
  let hasAny = alreadyHasTokens;
  for (const entry of slice) {
    const unit = toEntryUnit(entry);
    if (isEmptyEntryUnit(unit)) continue;
    tokens += countUnitTokens(unit) + (hasAny ? 1 : 0);
    hasAny = true;
  }
  return tokens;
}

export function resolveActiveMemoryChapterCount(input: {
  log: readonly LogEntry[];
  oldestLoadedIndex: number;
  chapters: readonly IndexedMemoryChapter[];
  historyBudget: number;
  share?: number;
}): number {
  const {
    log,
    oldestLoadedIndex,
    chapters,
    historyBudget,
    share = MEMORY_CAP_SHARE,
  } = input;
  const active = chapters.filter((chapter) => chapter.text.trim().length > 0);
  if (active.length === 0 || historyBudget <= 0) return active.length;

  const memoryCap = Math.floor(share * historyBudget);
  let activeCount = active.length;
  let currentStartOffset =
    findBoundaryOffsetInLog(log, active[activeCount - 1], oldestLoadedIndex) +
    1;
  let expandedTokens = countSliceEntryUnitTokens(
    log.slice(currentStartOffset),
    false,
  );

  while (activeCount > 0) {
    const candidate = active[activeCount - 1];
    if (candidate.startIndex < oldestLoadedIndex) break;
    const candidateStartOffset =
      activeCount === 1 && oldestLoadedIndex === 0
        ? 0
        : candidate.startIndex - oldestLoadedIndex;
    if (candidateStartOffset < 0 || candidateStartOffset > currentStartOffset) {
      break;
    }
    const addedTokens = countSliceEntryUnitTokens(
      log.slice(candidateStartOffset, currentStartOffset),
      expandedTokens > 0,
    );
    const nextVerbatimTokens = expandedTokens + addedTokens;
    const remainingMemoryTokens = Math.min(
      memoryCap,
      countMemoryChaptersTotalTokens(active.slice(0, activeCount - 1)),
    );
    if (nextVerbatimTokens + remainingMemoryTokens > historyBudget) {
      break;
    }
    expandedTokens = nextVerbatimTokens;
    currentStartOffset = candidateStartOffset;
    activeCount -= 1;
  }

  return activeCount;
}

export function assembleContextMessages(
  params: AssembleContextMessagesParams,
): AssembleContextMessagesResult {
  const {
    promptBudget,
    memory,
    onRequiredTokensExceeded,
    onRequiredWithPinnedExceeded,
    onNoHistoryIncluded,
  } = params;

  const base = selectBaseCards(params);
  if (base.requiredTokens > promptBudget) {
    onRequiredTokensExceeded?.(base.requiredTokens);
  }
  if (base.requiredWithPinned > promptBudget) {
    onRequiredWithPinnedExceeded?.(base.requiredWithPinned);
  }

  const historyBudget = Math.max(
    0,
    promptBudget - base.requiredTokens - base.storyBookTokens,
  );
  const activeChapters =
    memory?.chapters.filter((chapter) => chapter.text.trim().length > 0) ?? [];
  const chosen =
    memory && activeChapters.length > 0
      ? assembleWithMemory(params, base, {
          ...memory,
          chapters: activeChapters,
        })
      : assembleWholeHistory(params, base);

  if (chosen.hitTokenLimit && chosen.historyCount === 0) {
    onNoHistoryIncluded?.();
  }

  const result: AssembleContextMessagesResult = {
    messages: chosen.messages,
    usedTokens: chosen.usedTokens,
  };
  if (params.includeBreakdown && chosen.breakdown) {
    result.breakdown = chosen.breakdown;
  }
  if (memory) {
    result.memory = {
      historyBudget,
      usedMemoryTokens: chosen.usedMemoryTokens,
      verbatimTokensAfterBoundary: chosen.verbatimTokensAfterBoundary,
      activeChapterCount: chosen.activeChapterCount,
    };
  }
  return result;
}

function assembleWholeHistory(
  params: AssembleContextMessagesParams,
  base: BaseCards,
  expandedFromChapters = 0,
): HistoryAssembly {
  const {
    log,
    storyCards,
    requiredMeta,
    lateMeta = [],
    userMessage,
    promptBudget,
    includeLogEntry,
  } = params;
  const { requiredTokens, includedCardIds } = base;
  let { includedCards, storyBookTokens } = base;

  const effectiveLog = includeLogEntry ? log.filter(includeLogEntry) : log;
  const mergedLog = mergeLogEntries(effectiveLog);

  let historyTokens = 0;
  let totalVerbatimTokens = 0;
  const selectedHistory: ChatMessage[] = [];
  let hitTokenLimit = false;

  for (let i = mergedLog.length - 1; i >= 0; i--) {
    const message = mergedLog[i];
    if (isEmptyMergedMessage(message)) continue;

    const messageTokens = getHistoryMessageTokens(message);
    totalVerbatimTokens += messageTokens;
    if (hitTokenLimit) continue;

    const matchedCards = collectCardsForText(message.content, storyCards);
    const newCards = matchedCards.filter(
      (card) => !includedCardIds.has(card.id),
    );
    const tentativeStoryBookTokens =
      newCards.length > 0
        ? countStoryBookTokens([...includedCards, ...newCards])
        : storyBookTokens;

    const totalTokens =
      requiredTokens + tentativeStoryBookTokens + historyTokens + messageTokens;
    if (totalTokens <= promptBudget) {
      selectedHistory.unshift({ role: message.role, content: message.content });
      historyTokens += messageTokens;
      if (newCards.length > 0) {
        newCards.forEach((card) => includedCardIds.add(card.id));
        includedCards = storyCards.filter((card) =>
          includedCardIds.has(card.id),
        );
        storyBookTokens = countStoryBookTokens(includedCards);
      }
    } else {
      hitTokenLimit = true;
    }
  }

  const storyBookContent = buildStoryBookPrompt(includedCards);

  const messages: ChatMessage[] = [...requiredMeta];
  if (storyBookContent) {
    messages.push({ role: "system", content: storyBookContent });
  }
  messages.push(...selectedHistory);
  messages.push(...lateMeta);
  messages.push(userMessage);

  return {
    messages,
    usedTokens: requiredTokens + storyBookTokens + historyTokens,
    hitTokenLimit,
    historyCount: selectedHistory.length,
    verbatimTokensAfterBoundary: totalVerbatimTokens,
    usedMemoryTokens: 0,
    activeChapterCount: 0,
    ...(params.includeBreakdown
      ? {
          breakdown: {
            storyBookTokens,
            includedCards: summarizeIncludedCards(includedCards),
            memoryTokens: 0,
            includedChapters: [],
            totalChapterCount: expandedFromChapters,
            expandedChapterCount: expandedFromChapters,
            droppedChapterCount: 0,
            verbatimTokens: historyTokens,
            verbatimMessageCount: selectedHistory.length,
            trimmedHistory: hitTokenLimit,
          },
        }
      : {}),
  };
}

function findBoundaryOffsetInLog(
  log: readonly LogEntry[],
  lastChapter: IndexedMemoryChapter,
  oldestLoadedIndex: number,
): number {
  for (let i = log.length - 1; i >= 0; i -= 1) {
    if (log[i].id === lastChapter.endEntryId) return i;
  }
  if (lastChapter.endIndex < oldestLoadedIndex) return -1;
  return Math.min(log.length - 1, lastChapter.endIndex - oldestLoadedIndex);
}

type EntryUnit = {
  role: "user" | "assistant";
  content: string;
  chainKey?: string;
  entry: LogEntry;
};

const entryTokenCache = new WeakMap<
  LogEntry,
  { role: string; content: string; tokens: number }
>();

function toEntryUnit(entry: LogEntry): EntryUnit {
  const content = injectMode(entry.text, entry.mode);
  return entry.role === LogEntryRole.GM
    ? { role: "assistant", content, chainKey: entry.chainId ?? entry.id, entry }
    : { role: "user", content, entry };
}

function countUnitTokens(unit: EntryUnit): number {
  const cached = entryTokenCache.get(unit.entry);
  if (cached?.role === unit.role && cached.content === unit.content) {
    return cached.tokens;
  }
  const tokens = countMessageTokens([
    { role: unit.role, content: unit.content },
  ]);
  entryTokenCache.set(unit.entry, {
    role: unit.role,
    content: unit.content,
    tokens,
  });
  return tokens;
}

function isEmptyEntryUnit(unit: EntryUnit): boolean {
  return (
    unit.role === "assistant" &&
    (unit.content === "..." || unit.content.trim() === "")
  );
}

function joinVerbatimUnits(units: EntryUnit[]): ChatMessage[] {
  const messages: Array<ChatMessage & { chainKey?: string }> = [];
  for (const unit of units) {
    const last = messages.at(-1);
    if (
      unit.role === "assistant" &&
      last?.role === "assistant" &&
      last.chainKey === unit.chainKey
    ) {
      last.content += unit.content;
    } else {
      messages.push({
        role: unit.role,
        content: unit.content,
        chainKey: unit.chainKey,
      });
    }
  }
  return messages.map(({ role, content }) => ({ role, content }));
}

function expandFittingChapters(
  params: AssembleContextMessagesParams,
  base: BaseCards,
  options: StoryMemoryContextOptions,
): { activeCount: number; wholeIfAllExpanded: HistoryAssembly | null } {
  const { log, storyCards, promptBudget, includeLogEntry } = params;
  const oldestLoadedIndex = options.oldestLoadedIndex ?? 0;
  const chapters = options.chapters;
  const historyLimit = promptBudget - base.requiredTokens;
  const historyBudget = Math.max(0, historyLimit - base.storyBookTokens);
  const memoryCap = Math.floor(options.share * historyBudget);

  let activeCount = chapters.length;
  let currentStartOffset =
    findBoundaryOffsetInLog(log, chapters[activeCount - 1], oldestLoadedIndex) +
    1;

  const matchedIds = new Set(base.includedCardIds);
  let matchedCards = [...base.includedCards];
  let matchedStoryBookTokens = base.storyBookTokens;
  let verbatimTokens = 0;

  const addEntries = (slice: readonly LogEntry[]) => {
    const filtered = includeLogEntry ? slice.filter(includeLogEntry) : slice;
    for (const entry of filtered) {
      const unit = toEntryUnit(entry);
      if (isEmptyEntryUnit(unit)) continue;
      verbatimTokens += countUnitTokens(unit) + (verbatimTokens > 0 ? 1 : 0);
      const newCards = collectCardsForText(unit.content, storyCards).filter(
        (card) => !matchedIds.has(card.id),
      );
      if (newCards.length > 0) {
        newCards.forEach((card) => matchedIds.add(card.id));
        matchedCards = storyCards.filter((card) => matchedIds.has(card.id));
        matchedStoryBookTokens = countStoryBookTokens(matchedCards);
      }
    }
  };

  addEntries(log.slice(currentStartOffset));

  while (activeCount > 0) {
    const candidate = chapters[activeCount - 1];
    if (candidate.startIndex < oldestLoadedIndex) break;
    const candidateStartOffset =
      activeCount === 1 && oldestLoadedIndex === 0
        ? 0
        : candidate.startIndex - oldestLoadedIndex;
    if (candidateStartOffset < 0 || candidateStartOffset > currentStartOffset) {
      break;
    }

    if (activeCount === 1) {
      const whole = assembleWholeHistory(
        params,
        selectBaseCards(params),
        chapters.length,
      );
      if (!whole.hitTokenLimit) {
        return { activeCount: 0, wholeIfAllExpanded: whole };
      }
      break;
    }

    const prevTokens = verbatimTokens;
    const prevStoryBookTokens = matchedStoryBookTokens;
    const prevIds = new Set(matchedIds);
    const prevCards = matchedCards;

    addEntries(log.slice(candidateStartOffset, currentStartOffset));
    const remainingMemoryTokens = Math.min(
      memoryCap,
      countMemoryChaptersTotalTokens(chapters.slice(0, activeCount - 1)),
    );
    if (
      matchedStoryBookTokens + verbatimTokens + remainingMemoryTokens >
      historyLimit
    ) {
      verbatimTokens = prevTokens;
      matchedStoryBookTokens = prevStoryBookTokens;
      matchedIds.clear();
      prevIds.forEach((id) => matchedIds.add(id));
      matchedCards = prevCards;
      break;
    }

    currentStartOffset = candidateStartOffset;
    activeCount -= 1;
  }

  return { activeCount, wholeIfAllExpanded: null };
}

function assembleWithMemory(
  params: AssembleContextMessagesParams,
  base: BaseCards,
  options: StoryMemoryContextOptions,
): HistoryAssembly {
  const expanded = expandFittingChapters(params, base, options);
  if (expanded.wholeIfAllExpanded) {
    return expanded.wholeIfAllExpanded;
  }

  const activeChapters = options.chapters.slice(0, expanded.activeCount);
  const {
    log,
    storyCards,
    requiredMeta,
    lateMeta = [],
    userMessage,
    promptBudget,
    includeLogEntry,
  } = params;
  const oldestLoadedIndex = options.oldestLoadedIndex ?? 0;
  const lastChapter = activeChapters[activeChapters.length - 1];
  const boundaryOffset = findBoundaryOffsetInLog(
    log,
    lastChapter,
    oldestLoadedIndex,
  );
  const rawVerbatim = log.slice(boundaryOffset + 1);
  const effectiveVerbatim = includeLogEntry
    ? rawVerbatim.filter(includeLogEntry)
    : rawVerbatim;
  const verbatimUnits = effectiveVerbatim
    .map(toEntryUnit)
    .filter((unit) => !isEmptyEntryUnit(unit));

  const chapterUnits = [...activeChapters]
    .reverse()
    .map((chapter) => ({
      chapter,
      tokens: countMemoryChapterTokens(chapter.text),
    }))
    .filter((unit) => unit.tokens > 0);

  const { requiredTokens, includedCardIds } = base;
  let { includedCards, storyBookTokens } = base;
  const historyLimit = promptBudget - requiredTokens;
  const historyBudget = Math.max(0, historyLimit - storyBookTokens);
  const blockOverhead = getMemoryBlockOverhead();

  const memoryCap = Math.floor(options.share * historyBudget);
  let availableMemoryTokens = chapterUnits.length > 0 ? blockOverhead : 0;
  for (const unit of chapterUnits) {
    if (availableMemoryTokens >= memoryCap) break;
    availableMemoryTokens += unit.tokens;
  }
  const reserve = Math.min(memoryCap, availableMemoryTokens);

  const admitVerbatimWithCards = (
    text: string,
    historyTokens: number,
    limit: number,
  ) => {
    const newCards = collectCardsForText(text, storyCards).filter(
      (card) => !includedCardIds.has(card.id),
    );
    const nextStoryBookTokens =
      newCards.length > 0
        ? countStoryBookTokens([...includedCards, ...newCards])
        : storyBookTokens;
    if (nextStoryBookTokens + historyTokens > limit) return false;
    if (newCards.length > 0) {
      newCards.forEach((card) => includedCardIds.add(card.id));
      includedCards = storyCards.filter((card) => includedCardIds.has(card.id));
      storyBookTokens = nextStoryBookTokens;
    }
    return true;
  };

  let verbatimTokensAfterBoundary = 0;
  const verbatimCandidates = [...verbatimUnits].reverse().map((unit) => {
    const tokens = countUnitTokens(unit);
    verbatimTokensAfterBoundary += tokens;
    return { unit, tokens };
  });

  const selectedVerbatim: EntryUnit[] = [];
  const selectedChapters: IndexedMemoryChapter[] = [];
  let verbatimTokens = 0;
  let memoryTokens = 0;
  let nextVerbatim = 0;

  const fillVerbatim = (limit: number) => {
    while (nextVerbatim < verbatimCandidates.length) {
      const { unit, tokens } = verbatimCandidates[nextVerbatim];
      const stepTokens = tokens + (selectedVerbatim.length > 0 ? 1 : 0);
      if (
        !admitVerbatimWithCards(
          unit.content,
          verbatimTokens + memoryTokens + stepTokens,
          limit,
        )
      ) {
        return;
      }
      selectedVerbatim.unshift(unit);
      verbatimTokens += stepTokens;
      nextVerbatim += 1;
    }
  };

  fillVerbatim(historyLimit - reserve);

  for (const unit of chapterUnits) {
    const tokens =
      unit.tokens + (selectedChapters.length === 0 ? blockOverhead : 0);
    if (
      storyBookTokens + verbatimTokens + memoryTokens + tokens >
      historyLimit
    ) {
      break;
    }
    selectedChapters.unshift(unit.chapter);
    memoryTokens += tokens;
  }

  fillVerbatim(historyLimit);

  const messages: ChatMessage[] = [...requiredMeta];
  const storyBookContent = buildStoryBookPrompt(includedCards);
  if (storyBookContent) {
    messages.push({ role: "system", content: storyBookContent });
  }
  if (selectedChapters.length > 0) {
    messages.push({
      role: "system",
      content: formatMemoryBlock(selectedChapters),
    });
  }
  const verbatimMessages = joinVerbatimUnits(selectedVerbatim);
  messages.push(...verbatimMessages);
  messages.push(...lateMeta);
  messages.push(userMessage);

  const chapterPartNumber = new Map<string, number>();
  options.chapters.forEach((chapter, index) => {
    chapterPartNumber.set(chapter.endEntryId, index + 1);
  });

  const usedTokens =
    requiredTokens + storyBookTokens + verbatimTokens + memoryTokens;
  return {
    messages,
    usedTokens,
    hitTokenLimit:
      nextVerbatim < verbatimCandidates.length ||
      selectedChapters.length < chapterUnits.length,
    historyCount: selectedVerbatim.length + selectedChapters.length,
    verbatimTokensAfterBoundary,
    usedMemoryTokens: memoryTokens,
    activeChapterCount: activeChapters.length,
    ...(params.includeBreakdown
      ? {
          breakdown: {
            storyBookTokens,
            includedCards: summarizeIncludedCards(includedCards),
            memoryTokens,
            includedChapters: selectedChapters.map((chapter) => ({
              endEntryId: chapter.endEntryId,
              partNumber: chapterPartNumber.get(chapter.endEntryId) ?? 1,
              folded: Boolean(chapter.folded),
              stale: Boolean(chapter.stale),
              tokens: countMemoryChapterTokens(chapter.text),
            })),
            totalChapterCount: options.chapters.length,
            expandedChapterCount:
              options.chapters.length - expanded.activeCount,
            droppedChapterCount:
              activeChapters.length - selectedChapters.length,
            verbatimTokens,
            verbatimMessageCount: verbatimMessages.length,
            trimmedHistory: nextVerbatim < verbatimCandidates.length,
          },
        }
      : {}),
  };
}
