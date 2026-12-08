import { LogEntry, LogEntryMode, LogEntryRole } from "@/types/log.type";
import { Stat } from "@/types/stats.type";
import { ChatMessage, ChatRequest, ChatRequestOptions } from "./schema";
import {
  getActiveGmPrompt,
  getActiveStorytellerPrompt,
  getActiveContinueAuthorNote,
  INPUT_FORMAT_GUIDE,
} from "@/prompts";
import { getPromptComponentContent } from "@/lib/prompt-components";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";
import {
  GameMode,
  PromptComponent,
  PromptComponentType,
  StoryCard,
  Item,
  LLMModel,
  ResponseMode,
} from "@/types";
import { toast } from "sonner";
import { isFailedReplyPlaceholder } from "@/lib/story-memory";
import { ensureDesiredLogEntriesLoaded, injectMode } from "./contextAssembly";
import { useContextUsageStore } from "./contextUsage";
import { assembleStoryContext, storyMemoryEnabled } from "./memoryContext";
import { countMessageTokens, countTokens } from "./tokenCounter";

interface BuildMessageParams {
  log: LogEntry[];
  stats: Stat[];
  inventory: Item[];
  lastMessage: {
    text: string;
    mode: LogEntryMode;
  };
  /** Ephemeral one-shot writing guidance injected into lateMeta without polluting the log. */
  steerNote?: string;
  components?: PromptComponent[];
  storyCards: StoryCard[];
  model: LLMModel;
  options?: ChatRequestOptions;
  gameMode: GameMode;
}

export async function buildMessage(
  params: BuildMessageParams,
): Promise<ChatRequest> {
  const {
    log: _log,
    stats,
    inventory,
    lastMessage,
    steerNote,
    storyCards,
    model,
    components = [],
    gameMode,
  } = params;

  const settings = useSettingsStore.getState();
  const contextLimit = Math.min(
    model.contextLength ?? settings.contextWindow,
    settings.contextWindow,
  );
  const completionMax = Math.max(0, settings.maxTokens);
  const promptBudget = Math.max(1, contextLimit - completionMax);

  await ensureDesiredLogEntriesLoaded(useTaleStore.getState);
  const taleState = useTaleStore.getState();
  const effectiveLogSource = taleState.log;

  const formatStats = (stats: Stat[]) =>
    stats
      .map((s) =>
        s.description
          ? `${s.name} (${s.value}/${s.range[1]}): ${s.description}`
          : `${s.name}: ${s.value}/${s.range[1]}`,
      )
      .join("\n  ");

  const formatInventory = (items: Item[]) =>
    items
      .map((i) => (i.description ? `${i.name}: ${i.description}` : i.name))
      .join("\n  ");

  const statsBlock =
    stats.length === 0 ? "- Stats: []" : `- Stats:\n  ${formatStats(stats)}`;
  const inventoryBlock =
    inventory.length === 0
      ? "- Inventory: []"
      : `- Inventory:\n  ${formatInventory(inventory)}`;

  const gameState = `
**Game State:**
${statsBlock}
${inventoryBlock}
`;
  const userMessageContent = injectMode(lastMessage.text, lastMessage.mode);
  const userMessage =
    gameMode === GameMode.GM
      ? `${gameState}\n\n${userMessageContent}`
      : userMessageContent;
  const systemPrompt =
    gameMode === GameMode.GM
      ? getActiveGmPrompt()
      : getActiveStorytellerPrompt();

  const userMsg: ChatMessage = { role: "user", content: userMessage };
  const aiInstructions =
    getPromptComponentContent(
      components,
      PromptComponentType.AI_INSTRUCTIONS,
    ) || getActiveStorytellerPrompt();
  const plot = getPromptComponentContent(components, PromptComponentType.PLOT);
  const authorNote = getPromptComponentContent(
    components,
    PromptComponentType.AUTHOR_NOTE,
  );
  const aiInstructionsMsg: ChatMessage = {
    role: "system",
    content: `${aiInstructions}\n\n${INPUT_FORMAT_GUIDE}`,
  };
  const gmPromptMsg: ChatMessage | null =
    gameMode === GameMode.GM ? { role: "system", content: systemPrompt } : null;
  const plotMsg: ChatMessage | null = plot
    ? { role: "system", content: `**Plot:**\n${plot}` }
    : null;
  const requiredMeta: ChatMessage[] = [aiInstructionsMsg];
  if (gmPromptMsg) requiredMeta.push(gmPromptMsg);
  if (plotMsg) requiredMeta.push(plotMsg);

  const authorNoteMsg: ChatMessage | null = authorNote
    ? { role: "system", content: `**Author's Note:**\n${authorNote}` }
    : null;
  const continueNoteMsg: ChatMessage | null =
    lastMessage.mode === LogEntryMode.CONTINUE
      ? {
          role: "system",
          content: `**Continue Note:**\n${getActiveContinueAuthorNote()}`,
        }
      : null;
  const trimmedSteerNote = steerNote?.trim();
  const steerNoteMsg: ChatMessage | null = trimmedSteerNote
    ? {
        role: "system",
        content: `**Writing Guidance (this turn only):**\n${trimmedSteerNote}`,
      }
    : null;
  const lateMeta: ChatMessage[] = [];
  if (authorNoteMsg) lateMeta.push(authorNoteMsg);
  if (continueNoteMsg) lateMeta.push(continueNoteMsg);
  if (steerNoteMsg) lateMeta.push(steerNoteMsg);

  // Only the current turn is supplied separately; earlier repeated commands
  // still belong in the conversation history.
  let currentPlayerEntry: LogEntry | undefined;
  for (let i = effectiveLogSource.length - 1; i >= 0; i -= 1) {
    const entry = effectiveLogSource[i];
    if (
      entry.role === LogEntryRole.GM &&
      (!entry.text.trim() || entry.text === "...")
    ) {
      continue;
    }
    if (
      entry.role === LogEntryRole.PLAYER &&
      entry.text === lastMessage.text &&
      (entry.mode === lastMessage.mode ||
        (entry.mode === undefined &&
          (lastMessage.mode === LogEntryMode.STORY ||
            lastMessage.mode === LogEntryMode.DIRECT)))
    ) {
      currentPlayerEntry = entry;
    }
    break;
  }

  const assembled = assembleStoryContext(
    {
      log: effectiveLogSource,
      storyCards,
      requiredMeta,
      lateMeta,
      userMessage: userMsg,
      currentText: lastMessage.text,
      promptBudget,
      includeLogEntry: (entry) =>
        entry !== currentPlayerEntry && !isFailedReplyPlaceholder(entry),
      onRequiredTokensExceeded: (requiredTokens) => {
        toast.warning(
          `Context limit exceeded. Required messages use ${requiredTokens} tokens but only ${promptBudget} are available.`,
        );
      },
      onRequiredWithPinnedExceeded: (requiredTokens) => {
        toast.warning(
          `Context limit exceeded. Required messages and pinned cards use ${requiredTokens} tokens but only ${promptBudget} are available.`,
        );
      },
      onNoHistoryIncluded: () => {
        toast.warning(
          "No conversation history could be included due to token limits.",
        );
      },
    },
    {
      taleId: taleState.id,
      memoryChapters: taleState.memoryChapters,
      oldestLoadedIndex: taleState.oldestLoadedIndex,
      isNarrator: true,
    },
  );

  const aiInstructionsTokens = countMessageTokens([aiInstructionsMsg]);
  const gmPromptTokens = gmPromptMsg ? countMessageTokens([gmPromptMsg]) : 0;
  const plotTokens = plotMsg ? countMessageTokens([plotMsg]) : 0;
  const authorNoteTokens = authorNoteMsg
    ? countMessageTokens([authorNoteMsg])
    : 0;
  const continueNoteTokens = continueNoteMsg
    ? countMessageTokens([continueNoteMsg])
    : 0;
  const steerNoteTokens = steerNoteMsg ? countMessageTokens([steerNoteMsg]) : 0;
  const currentTurnTokens = countMessageTokens([userMsg]);
  const gameStateTokens =
    gameMode === GameMode.GM
      ? Math.min(currentTurnTokens, countTokens(gameState))
      : 0;

  const breakdown = assembled.breakdown;
  if (breakdown) {
    useContextUsageStore.getState().recordSnapshot({
      taleId: taleState.id,
      sentAt: Date.now(),
      modelId: model.id,
      modelName: model.name,
      gameMode,
      contextLimit,
      contextWindow: settings.contextWindow,
      maxTokens: completionMax,
      promptBudget,
      usedTokens: assembled.usedTokens,
      sections: {
        instructionsTokens:
          aiInstructionsTokens +
          gmPromptTokens +
          authorNoteTokens +
          continueNoteTokens +
          steerNoteTokens,
        aiInstructionsTokens,
        gmPromptTokens,
        authorNoteTokens,
        continueNoteTokens,
        steerNoteTokens,
        plotTokens,
        storyCardsTokens: breakdown.storyBookTokens,
        memoryTokens: breakdown.memoryTokens,
        historyTokens: breakdown.verbatimTokens,
        currentTurnTokens,
        gameStateTokens,
      },
      includedCards: breakdown.includedCards,
      includedChapters: breakdown.includedChapters,
      totalChapterCount: breakdown.totalChapterCount,
      expandedChapterCount: breakdown.expandedChapterCount,
      droppedChapterCount: breakdown.droppedChapterCount,
      verbatimMessageCount: breakdown.verbatimMessageCount,
      trimmedHistory: breakdown.trimmedHistory,
      storyMemoryEnabled: storyMemoryEnabled(),
      messages: assembled.messages,
    });
  }

  return {
    model: model.id,
    messages: assembled.messages,
    stream: true,
    max_tokens: useSettingsStore.getState().maxTokens,
    options: params.options,
    // Automatic response mode: Tool calling for GM mode, free form for Story Teller mode
    responseMode:
      gameMode === GameMode.GM
        ? ResponseMode.TOOL_CALLING
        : ResponseMode.FREE_FORM,
  };
}
