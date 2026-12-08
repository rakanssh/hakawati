import { getActiveContinuePrompt } from "@/prompts";
import {
  formatMemoryBlock,
  MEMORY_CAP_SHARE,
  type IndexedMemoryChapter,
} from "@/lib/story-memory";
import { textMatchesTrigger } from "@/lib/story-card-utils";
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
  entries: LogEntry[];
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
  cardScanDepth?: number | null;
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

const TRAILING_ROLL_PATTERN = /\s*\[Roll:\s*(\d{1,3})\/100\]\s*$/;

export function stripTrailingRoll(text: string): string {
  return text.replace(TRAILING_ROLL_PATTERN, "");
}

export function stripOuterQuotes(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === '"' && last === '"') {
      return trimmed.slice(1, -1).trim();
    }
    if ((first === "“" && last === "”") || (first === "«" && last === "»")) {
      const inner = trimmed.slice(1, -1);
      if (!inner.includes(first) && !inner.includes(last)) {
        return inner.trim();
      }
    }
  }
  return trimmed;
}

export function injectMode(text: string, mode?: LogEntryMode): string {
  if (mode === LogEntryMode.CONTINUE) {
    return getActiveContinuePrompt();
  }

  let body = text;
  let rollSuffix = "";
  const match = TRAILING_ROLL_PATTERN.exec(body);
  if (match) {
    rollSuffix = ` [Roll: ${match[1]}/100]`;
    body = body.slice(0, match.index);
  }

  if (mode === LogEntryMode.DIRECT) {
    return `[Director's Note: ${body}]${rollSuffix}`;
  }
  if (mode === LogEntryMode.STORY) {
    return `${body}${rollSuffix}`;
  }
  if (mode === LogEntryMode.DO) {
    return `Action: ${body}${rollSuffix}`;
  }
  if (mode === LogEntryMode.SAY) {
    return `Dialogue: "${stripOuterQuotes(body)}"${rollSuffix}`;
  }
  return `${body}${rollSuffix}`;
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

function selectPinnedCards(storyCards: readonly StoryCard[]): StoryCard[] {
  const seen = new Set<string>();
  const pinned: StoryCard[] = [];
  for (const card of storyCards) {
    if (!card.isPinned || seen.has(card.id)) continue;
    seen.add(card.id);
    pinned.push(card);
  }
  return pinned;
}

function selectTriggeredCards(
  storyCards: readonly StoryCard[],
  triggeredIds: ReadonlySet<string>,
  pinnedIds: ReadonlySet<string>,
): StoryCard[] {
  const seen = new Set<string>();
  const triggered: StoryCard[] = [];
  for (const card of storyCards) {
    if (
      card.isPinned ||
      pinnedIds.has(card.id) ||
      !triggeredIds.has(card.id) ||
      seen.has(card.id)
    ) {
      continue;
    }
    seen.add(card.id);
    triggered.push(card);
  }
  return triggered;
}

function collectCardsForText(
  text: string,
  storyCards: StoryCard[],
  excludedIds?: ReadonlySet<string>,
): StoryCard[] {
  const matched: StoryCard[] = [];
  const seen = new Set<string>();
  const lcText = text.toLowerCase();

  for (const card of storyCards) {
    if (card.isPinned || excludedIds?.has(card.id) || seen.has(card.id)) {
      continue;
    }

    if (card.triggers.some((trigger) => textMatchesTrigger(lcText, trigger))) {
      seen.add(card.id);
      matched.push(card);
    }
  }

  return matched;
}

const PINNED_STORYBOOK_HEADING = "**StoryBook:**";
const TRIGGERED_STORYBOOK_HEADING = "**Relevant StoryBook:**";

function buildStoryBookPrompt(
  cards: StoryCard[],
  heading = PINNED_STORYBOOK_HEADING,
): string {
  if (!cards.length) return "";

  const entries = cards.map(
    (card, i) => `${i + 1}. ${card.title}\n${card.content}`,
  );
  return `${heading}\n\n${entries.join("\n\n")}`;
}

function countStoryBookTokens(
  cards: StoryCard[],
  heading = PINNED_STORYBOOK_HEADING,
): number {
  const content = buildStoryBookPrompt(cards, heading);
  return content ? countMessageTokens([{ role: "system", content }]) : 0;
}

function mergeLeadingSystem(
  requiredMeta: readonly ChatMessage[],
  pinnedStoryBook: string,
  memoryBlock: string,
): ChatMessage[] {
  const extraParts = [pinnedStoryBook, memoryBlock].filter(Boolean);
  if (requiredMeta.every((message) => message.role === "system")) {
    const parts = [
      ...requiredMeta.map((message) => message.content),
      ...extraParts,
    ].filter((part) => part.trim().length > 0);
    return parts.length > 0
      ? [{ role: "system", content: parts.join("\n\n") }]
      : [];
  }
  return [
    ...requiredMeta,
    ...extraParts.map((content) => ({ role: "system" as const, content })),
  ];
}

function mergeLateSystem(
  triggeredStoryBook: string,
  lateMeta: readonly ChatMessage[],
): ChatMessage[] {
  if (lateMeta.every((message) => message.role === "system")) {
    const parts = [
      triggeredStoryBook,
      ...lateMeta.map((message) => message.content),
    ].filter((part) => part.trim().length > 0);
    return parts.length > 0
      ? [{ role: "system", content: parts.join("\n\n") }]
      : [];
  }
  return [
    ...(triggeredStoryBook
      ? [{ role: "system" as const, content: triggeredStoryBook }]
      : []),
    ...lateMeta,
  ];
}

function mergeLogEntries(log: readonly LogEntry[]): MergedMessage[] {
  const merged: MergedMessage[] = [];

  for (const entry of log) {
    if (entry.role === LogEntryRole.GM) {
      const content = entry.text;
      const chainKey = entry.chainId ?? entry.id;
      const last = merged[merged.length - 1];

      if (last && last.role === "assistant" && last.chainKey === chainKey) {
        last.content += content;
        last.entries.push(entry);
      } else {
        merged.push({
          role: "assistant",
          content,
          chainKey,
          firstEntry: entry,
          entries: [entry],
        });
      }
    } else {
      merged.push({
        role: "user",
        content: injectMode(entry.text, entry.mode),
        firstEntry: entry,
        entries: [entry],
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
  pinnedCardIds: Set<string>;
  pinnedCards: StoryCard[];
  pinnedStoryBookTokens: number;
  triggeredCardIds: Set<string>;
  triggeredCards: StoryCard[];
  triggeredStoryBookTokens: number;
  storyBookTokens: number;
  cardScanEntries: ReadonlySet<LogEntry> | null;
}

function selectCardScanEntries(
  params: AssembleContextMessagesParams,
): ReadonlySet<LogEntry> | null {
  const { log, includeLogEntry, cardScanDepth } = params;
  if (cardScanDepth == null) return null;
  const merged = mergeLogEntries(
    includeLogEntry ? log.filter(includeLogEntry) : log,
  );
  const entries = new Set<LogEntry>();
  let remaining = Math.max(0, Math.floor(cardScanDepth));
  for (let i = merged.length - 1; i >= 0 && remaining > 0; i -= 1) {
    if (isEmptyMergedMessage(merged[i])) continue;
    merged[i].entries.forEach((entry) => entries.add(entry));
    remaining -= 1;
  }
  return entries;
}

function scansForCards(base: BaseCards, entry: LogEntry): boolean {
  return base.cardScanEntries?.has(entry) ?? true;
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

  const pinnedCards = selectPinnedCards(storyCards);
  const pinnedCardIds = new Set(pinnedCards.map((card) => card.id));
  const pinnedStoryBookTokens = countStoryBookTokens(
    pinnedCards,
    PINNED_STORYBOOK_HEADING,
  );
  const requiredWithPinned = requiredTokens + pinnedStoryBookTokens;

  const triggeredCardIds = new Set<string>();
  let triggeredCards: StoryCard[] = [];
  let triggeredStoryBookTokens = 0;

  const currentCards = currentText
    ? collectCardsForText(currentText, storyCards, pinnedCardIds)
    : [];
  if (currentCards.length > 0) {
    const candidateIds = new Set(currentCards.map((card) => card.id));
    const candidateCards = selectTriggeredCards(
      storyCards,
      candidateIds,
      pinnedCardIds,
    );
    const candidateTokens = countStoryBookTokens(
      candidateCards,
      TRIGGERED_STORYBOOK_HEADING,
    );
    if (
      requiredTokens + pinnedStoryBookTokens + candidateTokens <=
      promptBudget
    ) {
      candidateIds.forEach((id) => triggeredCardIds.add(id));
      triggeredCards = candidateCards;
      triggeredStoryBookTokens = candidateTokens;
    }
  }

  return {
    requiredTokens,
    requiredWithPinned,
    pinnedCardIds,
    pinnedCards,
    pinnedStoryBookTokens,
    triggeredCardIds,
    triggeredCards,
    triggeredStoryBookTokens,
    storyBookTokens: pinnedStoryBookTokens + triggeredStoryBookTokens,
    cardScanEntries: selectCardScanEntries(params),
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
  const { requiredTokens, pinnedCardIds, pinnedCards, pinnedStoryBookTokens } =
    base;
  const triggeredCardIds = new Set(base.triggeredCardIds);
  let triggeredCards = [...base.triggeredCards];
  let triggeredStoryBookTokens = base.triggeredStoryBookTokens;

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

    const matchedCards = scansForCards(base, message.firstEntry)
      ? collectCardsForText(message.content, storyCards, pinnedCardIds)
      : [];
    const newCards = matchedCards.filter(
      (card) => !triggeredCardIds.has(card.id),
    );
    let candidateTriggeredCards = triggeredCards;
    let tentativeTriggeredTokens = triggeredStoryBookTokens;
    if (newCards.length > 0) {
      const candidateIds = new Set(triggeredCardIds);
      newCards.forEach((card) => candidateIds.add(card.id));
      candidateTriggeredCards = selectTriggeredCards(
        storyCards,
        candidateIds,
        pinnedCardIds,
      );
      tentativeTriggeredTokens = countStoryBookTokens(
        candidateTriggeredCards,
        TRIGGERED_STORYBOOK_HEADING,
      );
    }

    const totalTokens =
      requiredTokens +
      pinnedStoryBookTokens +
      tentativeTriggeredTokens +
      historyTokens +
      messageTokens;
    if (totalTokens <= promptBudget) {
      selectedHistory.unshift({ role: message.role, content: message.content });
      historyTokens += messageTokens;
      if (newCards.length > 0) {
        newCards.forEach((card) => triggeredCardIds.add(card.id));
        triggeredCards = candidateTriggeredCards;
        triggeredStoryBookTokens = tentativeTriggeredTokens;
      }
    } else {
      hitTokenLimit = true;
    }
  }

  const storyBookTokens = pinnedStoryBookTokens + triggeredStoryBookTokens;
  const includedCards = [...pinnedCards, ...triggeredCards];
  const pinnedStoryBook = buildStoryBookPrompt(
    pinnedCards,
    PINNED_STORYBOOK_HEADING,
  );
  const triggeredStoryBook = buildStoryBookPrompt(
    triggeredCards,
    TRIGGERED_STORYBOOK_HEADING,
  );

  const messages: ChatMessage[] = [
    ...mergeLeadingSystem(requiredMeta, pinnedStoryBook, ""),
    ...selectedHistory,
    ...mergeLateSystem(triggeredStoryBook, lateMeta),
    userMessage,
  ];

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
  return entry.role === LogEntryRole.GM
    ? {
        role: "assistant",
        content: entry.text,
        chainKey: entry.chainId ?? entry.id,
        entry,
      }
    : {
        role: "user",
        content: injectMode(entry.text, entry.mode),
        entry,
      };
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

  const matchedTriggeredIds = new Set(base.triggeredCardIds);
  let matchedTriggeredCards = [...base.triggeredCards];
  let matchedStoryBookTokens = base.storyBookTokens;
  let verbatimTokens = 0;

  const addEntries = (slice: readonly LogEntry[]) => {
    const filtered = includeLogEntry ? slice.filter(includeLogEntry) : slice;
    for (const entry of filtered) {
      const unit = toEntryUnit(entry);
      if (isEmptyEntryUnit(unit)) continue;
      verbatimTokens += countUnitTokens(unit) + (verbatimTokens > 0 ? 1 : 0);
      if (!scansForCards(base, entry)) continue;
      const newCards = collectCardsForText(
        unit.content,
        storyCards,
        base.pinnedCardIds,
      ).filter((card) => !matchedTriggeredIds.has(card.id));
      if (newCards.length > 0) {
        newCards.forEach((card) => matchedTriggeredIds.add(card.id));
        matchedTriggeredCards = selectTriggeredCards(
          storyCards,
          matchedTriggeredIds,
          base.pinnedCardIds,
        );
        matchedStoryBookTokens =
          base.pinnedStoryBookTokens +
          countStoryBookTokens(
            matchedTriggeredCards,
            TRIGGERED_STORYBOOK_HEADING,
          );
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
      const whole = assembleWholeHistory(params, base, chapters.length);
      if (!whole.hitTokenLimit) {
        return { activeCount: 0, wholeIfAllExpanded: whole };
      }
      break;
    }

    const prevTokens = verbatimTokens;
    const prevStoryBookTokens = matchedStoryBookTokens;
    const prevIds = new Set(matchedTriggeredIds);
    const prevCards = matchedTriggeredCards;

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
      matchedTriggeredIds.clear();
      prevIds.forEach((id) => matchedTriggeredIds.add(id));
      matchedTriggeredCards = prevCards;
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

  const { requiredTokens, pinnedCardIds, pinnedCards, pinnedStoryBookTokens } =
    base;
  const triggeredCardIds = new Set(base.triggeredCardIds);
  let triggeredCards = [...base.triggeredCards];
  let triggeredStoryBookTokens = base.triggeredStoryBookTokens;
  let storyBookTokens = base.storyBookTokens;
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
    unit: EntryUnit,
    historyTokens: number,
    limit: number,
  ) => {
    const newCards = scansForCards(base, unit.entry)
      ? collectCardsForText(unit.content, storyCards, pinnedCardIds).filter(
          (card) => !triggeredCardIds.has(card.id),
        )
      : [];
    let candidateTriggeredCards = triggeredCards;
    let nextTriggeredTokens = triggeredStoryBookTokens;
    if (newCards.length > 0) {
      const candidateIds = new Set(triggeredCardIds);
      newCards.forEach((card) => candidateIds.add(card.id));
      candidateTriggeredCards = selectTriggeredCards(
        storyCards,
        candidateIds,
        pinnedCardIds,
      );
      nextTriggeredTokens = countStoryBookTokens(
        candidateTriggeredCards,
        TRIGGERED_STORYBOOK_HEADING,
      );
    }
    const nextStoryBookTokens = pinnedStoryBookTokens + nextTriggeredTokens;
    if (nextStoryBookTokens + historyTokens > limit) return false;
    if (newCards.length > 0) {
      newCards.forEach((card) => triggeredCardIds.add(card.id));
      triggeredCards = candidateTriggeredCards;
      triggeredStoryBookTokens = nextTriggeredTokens;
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
          unit,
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

  const includedCards = [...pinnedCards, ...triggeredCards];
  const pinnedStoryBook = buildStoryBookPrompt(
    pinnedCards,
    PINNED_STORYBOOK_HEADING,
  );
  const triggeredStoryBook = buildStoryBookPrompt(
    triggeredCards,
    TRIGGERED_STORYBOOK_HEADING,
  );
  const memoryBlock =
    selectedChapters.length > 0 ? formatMemoryBlock(selectedChapters) : "";
  const verbatimMessages = joinVerbatimUnits(selectedVerbatim);
  const messages: ChatMessage[] = [
    ...mergeLeadingSystem(requiredMeta, pinnedStoryBook, memoryBlock),
    ...verbatimMessages,
    ...mergeLateSystem(triggeredStoryBook, lateMeta),
    userMessage,
  ];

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
