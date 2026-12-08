import {
  useState,
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { nanoid } from "nanoid";
import { toast } from "sonner";
import { useTaleStore } from "@/store/useTaleStore";
import { usePassageTakesStore } from "@/store/usePassageTakesStore";
import {
  claimPlayActivity,
  tryBeginPlayActivity,
  usePlayActivityStore,
} from "@/store/usePlayActivityStore";
import {
  isModelRoleConfigured,
  useSettingsStore,
} from "@/store/useSettingsStore";
import { useLLM } from "@/hooks/useLLM";
import { usePersistTale } from "@/hooks/useGameSaves";
import {
  LLMAction,
  LogEntry,
  LogEntryMode,
  LogEntryRole,
  type LogActionState,
} from "@/types/log.type";
import { Action, getLogErrorReason } from "@/lib/play-utils";
import { showSaveError } from "@/lib/save-errors";
import { stripTrailingRoll } from "@/services/llm/contextAssembly";
import {
  cancelStoryMemory,
  isStoryMemoryBackfilling,
  scheduleStoryMemory,
} from "@/services/story-memory";
import { ensureLogEntriesLoaded } from "@/services/tale-log";

const BEGIN_STORY_PROMPT = "Begin the story.";

interface UsePlaySessionOptions {
  onSaveComplete?: () => void;
}

interface UsePlaySessionReturn {
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  action: Action;
  setAction: (action: Action) => void;
  loading: boolean;
  saving: boolean;
  handleSubmit: () => Promise<void>;
  handleContinue: () => void;
  handleRetry: (steerNote?: string) => void;
  handleSelectTake: (index: number) => Promise<void>;
  handleUndo: () => void;
  handleRedo: () => void;
  handleStop: () => void;
  executeLlmSend: (
    message: string,
    mode: LogEntryMode,
    options?: ExecuteLlmSendOptions,
  ) => Promise<LogEntry | null>;
}

type RetryTakeSeed = {
  priorTakes: LogEntry[];
  notes: Record<string, string>;
};

type ExecuteLlmSendOptions = {
  continueChain?: boolean;
  persistence?: GenerationPersistence;
  sessionRevision?: number;
  steerNote?: string;
  retryTakes?: RetryTakeSeed;
};

function cloneLogEntry(entry: LogEntry): LogEntry {
  return structuredClone(entry);
}

function stripActionState(entry: LogEntry): LogEntry {
  if (!entry.actions && !entry.actionState) return entry;
  const { actions: _actions, actionState: _actionState, ...rest } = entry;
  return rest;
}

function sameActionState(a: LogActionState, b: LogActionState): boolean {
  if (
    a.stats.length !== b.stats.length ||
    a.inventory.length !== b.inventory.length
  ) {
    return false;
  }
  return (
    a.stats.every((stat, i) => {
      const other = b.stats[i];
      return (
        stat.name === other.name &&
        stat.value === other.value &&
        stat.range[0] === other.range[0] &&
        stat.range[1] === other.range[1] &&
        (stat.description ?? "") === (other.description ?? "")
      );
    }) &&
    a.inventory.every((item, i) => {
      const other = b.inventory[i];
      return (
        item.id === other.id &&
        item.name === other.name &&
        (item.description ?? "") === (other.description ?? "")
      );
    })
  );
}

function getExpectedActionState(
  currentTake: LogEntry,
  takes: LogEntry[],
): LogActionState | null {
  if (currentTake.actionState) return currentTake.actionState.after;
  return takes.find((take) => take.actionState)?.actionState?.before ?? null;
}

function rollD100(): number {
  return Math.floor(Math.random() * 100) + 1;
}

type GenerationPersistence =
  | {
      type: "new-turn";
      pendingEntries: LogEntry[];
      leadingEntries?: LogEntry[];
      fallbackToAppend?: boolean;
      cancelEntryCount?: number;
    }
  | { type: "continuation"; leadingEntries?: LogEntry[] }
  | {
      type: "retry-turn";
      previousEntries: LogEntry[];
      leadingEntries?: LogEntry[];
      preserveOnEmptyError?: boolean;
    }
  | {
      type: "retry-entry";
      previousEntry: LogEntry;
      preserveOnEmptyError?: boolean;
    };

function isAbortError(error: unknown): boolean {
  if (!error) return false;

  const toString = (val: unknown): string =>
    typeof val === "string" ? val : "";

  if (error instanceof Error) {
    if (error.name === "AbortError") return true;
    const text = `${error.name} ${error.message}`.toLowerCase();
    return text.includes("abort") || text.includes("cancel");
  }

  if (typeof error === "string") {
    const text = error.toLowerCase();
    return text.includes("abort") || text.includes("cancel");
  }

  if (typeof error === "object") {
    const obj = error as Record<string, unknown>;
    const text =
      `${toString(obj.name)} ${toString(obj.message)} ${toString(obj.code)}`.toLowerCase();
    return (
      obj.name === "AbortError" ||
      text.includes("abort") ||
      text.includes("cancel")
    );
  }

  return false;
}

/**
 * Processes LLM actions and applies them to the tale store
 */
function processActions(actions: LLMAction[]): void {
  const { modifyStat, addToInventory, removeFromInventoryByName, addToStats } =
    useTaleStore.getState();

  for (const action of actions) {
    switch (action.type) {
      case "MODIFY_STAT": {
        const name = action.payload.name;
        const value = action.payload.value;
        if (name && typeof value === "number") {
          modifyStat(name, value);
        }
        break;
      }
      case "ADD_TO_INVENTORY": {
        const item = action.payload.item;
        if (typeof item === "string" && item.length > 0) {
          addToInventory(item);
        }
        break;
      }
      case "REMOVE_FROM_INVENTORY": {
        const item = action.payload.item;
        if (typeof item === "string" && item.length > 0) {
          removeFromInventoryByName(item);
        }
        break;
      }
      case "ADD_TO_STATS": {
        const name = action.payload.name;
        const value = action.payload.value;
        if (name && typeof value === "number") {
          addToStats({
            name,
            value,
            range: [0, 100],
          });
        }
        break;
      }
      default:
        console.warn("Unknown action type:", action.type);
    }
  }
}

function snapshotActionState(): LogActionState {
  const { stats, inventory } = useTaleStore.getState();
  return {
    stats: stats.map((stat) => ({
      ...stat,
      range: [...stat.range] as [number, number],
    })),
    inventory: inventory.map((item) => ({ ...item })),
  };
}

type RestorableActionMode =
  | LogEntryMode.DO
  | LogEntryMode.SAY
  | LogEntryMode.DIRECT;

function isRestorableActionMode(
  mode?: LogEntryMode,
): mode is RestorableActionMode {
  return (
    mode === LogEntryMode.DO ||
    mode === LogEntryMode.SAY ||
    mode === LogEntryMode.DIRECT
  );
}

function resolvePlayerEntryMode(
  entry: LogEntry,
  isInitialEntry: boolean,
): LogEntryMode {
  return (
    entry.mode ?? (isInitialEntry ? LogEntryMode.DIRECT : LogEntryMode.STORY)
  );
}

function hasVisibleGeneratedText(entry: LogEntry | null | undefined): boolean {
  return Boolean(entry?.text.trim());
}

function isStoryInput(entry: LogEntry): boolean {
  if (entry.isStoryInput) return true;
  // Earlier versions saved passages unmarked, in this shape.
  return (
    entry.role === LogEntryRole.GM &&
    entry.text.startsWith("\n\n") &&
    entry.text.endsWith(" ") &&
    !entry.thinking &&
    !entry.actions?.length &&
    entry.error === undefined
  );
}

type GenerationPersistenceActions = {
  taleId: string;
  getLog: () => LogEntry[];
  removeGeneratedPlaceholder: () => void;
  removeTrailingEntries: (entries?: LogEntry[]) => void;
  restoreLogEntry: (entry: LogEntry) => void;
  saveTurn: (
    taleId: string,
    entries: LogEntry[],
    createdAt?: number,
  ) => Promise<void>;
  completePendingTurn: (
    taleId: string,
    pendingEntries: LogEntry[],
    entries: LogEntry[],
    createdAt?: number,
    fallbackToAppend?: boolean,
  ) => Promise<void>;
  retryTurn: (
    taleId: string,
    previousEntries: LogEntry[],
    entries: LogEntry[],
    createdAt?: number,
  ) => Promise<void>;
  retryEntry: (
    taleId: string,
    previousEntry: LogEntry,
    replacementEntry: LogEntry,
  ) => Promise<void>;
  undoToEntryCount: (taleId: string, entryCount?: number) => Promise<void>;
};

async function persistGeneratedResponse({
  persistence,
  finalGmEntry,
  sendAborted,
  sendError,
  actions,
}: {
  persistence: GenerationPersistence;
  finalGmEntry: LogEntry | null;
  sendAborted: boolean;
  sendError?: unknown;
  actions: GenerationPersistenceActions;
}): Promise<"saved" | "cancelled" | "missing"> {
  if (sendAborted && !hasVisibleGeneratedText(finalGmEntry)) {
    actions.removeGeneratedPlaceholder();

    if (persistence.type === "new-turn") {
      if (persistence.cancelEntryCount !== undefined) {
        actions.removeTrailingEntries(
          persistence.leadingEntries ?? persistence.pendingEntries,
        );
        await actions.undoToEntryCount(
          actions.taleId,
          persistence.cancelEntryCount,
        );
      }
      return "cancelled";
    }

    if (persistence.type === "continuation") {
      actions.removeTrailingEntries(persistence.leadingEntries);
      return "cancelled";
    }

    if (persistence.type === "retry-turn") {
      const restoredEntry = persistence.previousEntries.at(-1);
      if (restoredEntry) actions.restoreLogEntry(restoredEntry);
      return "cancelled";
    }

    actions.restoreLogEntry(persistence.previousEntry);
    return "cancelled";
  }

  if (
    (persistence.type === "retry-entry" || persistence.type === "retry-turn") &&
    persistence.preserveOnEmptyError &&
    !hasVisibleGeneratedText(finalGmEntry) &&
    (sendError !== undefined || finalGmEntry?.error !== undefined)
  ) {
    actions.removeGeneratedPlaceholder();
    const restoredEntry =
      persistence.type === "retry-entry"
        ? persistence.previousEntry
        : persistence.previousEntries.at(-1);
    if (restoredEntry) actions.restoreLogEntry(restoredEntry);
    const reason = getLogErrorReason(finalGmEntry?.error ?? sendError);
    toast.error(reason ?? "Failed to retry passage.");
    return "cancelled";
  }

  if (!finalGmEntry) return "missing";

  const latestLog = actions.getLog();
  const resolveEntries = (entries: LogEntry[] = []) =>
    entries.map(
      (candidate) =>
        latestLog.find((logEntry) => logEntry.id === candidate.id) ?? candidate,
    );

  if (persistence.type === "new-turn") {
    const pendingEntries = resolveEntries(persistence.pendingEntries);
    const leadingEntries = resolveEntries(
      persistence.leadingEntries ?? persistence.pendingEntries,
    );
    await actions.completePendingTurn(
      actions.taleId,
      pendingEntries,
      [...leadingEntries, finalGmEntry],
      Date.now(),
      persistence.fallbackToAppend ?? false,
    );
    return "saved";
  }

  if (persistence.type === "continuation") {
    await actions.saveTurn(actions.taleId, [
      ...resolveEntries(persistence.leadingEntries),
      finalGmEntry,
    ]);
    return "saved";
  }

  if (persistence.type === "retry-turn") {
    await actions.retryTurn(
      actions.taleId,
      resolveEntries(persistence.previousEntries),
      [...resolveEntries(persistence.leadingEntries), finalGmEntry],
    );
    return "saved";
  }

  await actions.retryEntry(
    actions.taleId,
    persistence.previousEntry,
    finalGmEntry,
  );
  return "saved";
}

export function usePlaySession(
  options: UsePlaySessionOptions = {},
): UsePlaySessionReturn {
  const { onSaveComplete } = options;

  const [input, setInput] = useState("");
  const [action, setAction] = useState<Action>({
    type: LogEntryMode.DO,
    isRolling: false,
  });

  const { send, loading, cancel } = useLLM();
  const {
    saveTurn,
    completePendingTurn,
    retryTurn,
    editEntry,
    retryEntry,
    undoToEntryCount,
    redoEntry,
    saving: persisting,
  } = usePersistTale();
  const assistantWriting = usePlayActivityStore(
    (state) => state.assistantWriting > 0,
  );
  const saving = persisting || assistantWriting;
  const narratorConfig = useSettingsStore((state) => state.modelRoles.narrator);
  const randomSeed = useSettingsStore((state) => state.randomSeed);

  const { addLog, updateLogEntry, removeLastLogEntry, restoreLogEntry } =
    useTaleStore();

  const taleId = useTaleStore((state) => state.id);
  const sessionRevisionRef = useRef(0);
  const swappingTakeRef = useRef(false);
  useEffect(
    () => () => {
      sessionRevisionRef.current += 1;
      cancel();
      cancelStoryMemory();
      usePassageTakesStore.getState().clearTakes();
    },
    [taleId, cancel],
  );

  const handleStop = useCallback(() => {
    if (!loading) return;
    cancel();
  }, [cancel, loading]);

  const removeTrailingEntries = useCallback(
    (entries: LogEntry[] = []) => {
      for (const entry of [...entries].reverse()) {
        if (useTaleStore.getState().log.at(-1)?.id !== entry.id) continue;
        removeLastLogEntry();
      }
    },
    [removeLastLogEntry],
  );

  const executeLlmSend = useCallback(
    async (
      message: string,
      mode: LogEntryMode,
      options: ExecuteLlmSendOptions = {},
    ) => {
      const sessionRevision =
        options.sessionRevision ?? sessionRevisionRef.current;
      const persistence: GenerationPersistence = options.persistence ?? {
        type: "continuation",
      };
      const endNarration =
        tryBeginPlayActivity("narrating", ["assistantWriting"]) ??
        (await claimPlayActivity("narrating", ["assistantWriting"]));
      let replySaved = false;
      try {
        const isCurrentSession = () =>
          sessionRevisionRef.current === sessionRevision &&
          useTaleStore.getState().id === taleId;
        const persistenceActions = (
          removeGeneratedPlaceholder: () => void,
        ): GenerationPersistenceActions => ({
          taleId,
          getLog: () => useTaleStore.getState().log,
          removeGeneratedPlaceholder,
          removeTrailingEntries,
          restoreLogEntry,
          saveTurn,
          completePendingTurn,
          retryTurn,
          retryEntry,
          undoToEntryCount,
        });
        if (!isCurrentSession()) {
          if (useTaleStore.getState().id !== taleId) return null;
          // Play closed before the reply began, so undo it like Stop would.
          await persistGeneratedResponse({
            persistence,
            finalGmEntry: null,
            sendAborted: true,
            actions: persistenceActions(() => undefined),
          }).catch((error) => {
            console.error("Failed to cancel tale generation:", error);
            showSaveError();
          });
          return null;
        }
        if (!isModelRoleConfigured(narratorConfig)) {
          console.error("Narrator model not configured.");
          toast.error("No narrator model selected. Choose one in Settings.");
          return null;
        }

        const continueChain = options.continueChain ?? false;
        let payloadText = message;
        if (mode === LogEntryMode.CONTINUE) {
          const currentLog = useTaleStore.getState().log;
          const lastGm = [...currentLog]
            .reverse()
            .find((e) => e.role === LogEntryRole.GM);
          if (!lastGm) {
            console.error("No GM entry to continue.");
            return null;
          }
          payloadText = lastGm.text;
        }

        let gmResponseId: string;
        if (continueChain) {
          const lastEntry = useTaleStore.getState().log.at(-1);
          if (!lastEntry || lastEntry.role !== LogEntryRole.GM) {
            console.error("No GM entry to continue.");
            return null;
          }
          const chainId = lastEntry.chainId ?? lastEntry.id;
          gmResponseId = nanoid();
          addLog({
            id: gmResponseId,
            role: LogEntryRole.GM,
            text: "",
            mode: LogEntryMode.STORY,
            chainId,
          });
        } else {
          gmResponseId = nanoid();
          addLog({
            id: gmResponseId,
            role: LogEntryRole.GM,
            text: "",
            mode: LogEntryMode.STORY,
            chainId: gmResponseId,
          });
        }

        let storyContent = "";
        let thinkingContent = "";
        let rafId: number | null = null;
        let sendError: unknown = null;
        let sendAborted = false;
        const flushResponse = () => {
          rafId = null;
          if (!isCurrentSession()) return;
          updateLogEntry(gmResponseId, {
            ...(storyContent.length > 0 ? { text: storyContent } : {}),
            ...(thinkingContent ? { thinking: thinkingContent } : {}),
          });
        };
        const scheduleFlush = () => {
          if (rafId !== null) return;
          const raf = globalThis.requestAnimationFrame;
          if (typeof raf === "function") {
            rafId = raf(() => flushResponse());
          } else {
            // Fallback (non-browser/test env)
            flushResponse();
          }
        };
        const recordError = (error: unknown) => {
          console.error("LLM Error:", error);
          updateLogEntry(gmResponseId, {
            error: getLogErrorReason(error) ?? true,
            ...(thinkingContent ? { thinking: thinkingContent } : {}),
          });
        };

        const trimmedSteer = options.steerNote?.trim();
        try {
          const payload = trimmedSteer
            ? { text: payloadText, mode, steerNote: trimmedSteer }
            : { text: payloadText, mode };
          const sendResult = await send(payload, {
            onStoryStream: (storyChunk) => {
              if (!isCurrentSession()) return;
              storyContent += storyChunk;
              scheduleFlush();
            },
            onThinkingStream: (thinkingChunk) => {
              if (!isCurrentSession()) return;
              thinkingContent += thinkingChunk;
              scheduleFlush();
            },
            onActionsReady: (actions) => {
              if (!isCurrentSession()) return;
              console.debug(
                `Processing received actions: ${JSON.stringify(actions)}`,
              );
              if (Array.isArray(actions) && actions.length > 0) {
                const previous = useTaleStore
                  .getState()
                  .log.find((entry) => entry.id === gmResponseId);
                const before =
                  previous?.actionState?.before ?? snapshotActionState();
                processActions(actions);
                updateLogEntry(gmResponseId, {
                  actions: [...(previous?.actions ?? []), ...actions],
                  actionState: { before, after: snapshotActionState() },
                });
              }
            },
            onActionParseError: () => {
              if (!isCurrentSession()) return;
              console.warn("Failed to parse actions from LLM response");
              updateLogEntry(gmResponseId, {
                isActionError: true,
              });
            },
            onError: (error) => {
              if (!isCurrentSession()) return;
              if (isAbortError(error)) return;
              recordError(error);
            },
          });
          if (sendResult.status === "aborted") {
            sendAborted = true;
            sendError = sendResult.error;
          } else if (sendResult.status === "error") {
            sendError = sendResult.error;
          }
        } catch (error) {
          sendError = error;
          if (isAbortError(error)) {
            sendAborted = true;
          }
          if (isCurrentSession() && !isAbortError(error)) {
            recordError(error);
          }
        } finally {
          if (rafId !== null) {
            const cancelRaf = globalThis.cancelAnimationFrame;
            if (typeof cancelRaf === "function") cancelRaf(rafId);
            rafId = null;
            if (
              isCurrentSession() &&
              (storyContent.length > 0 || thinkingContent.length > 0)
            ) {
              updateLogEntry(gmResponseId, {
                ...(storyContent.length > 0 ? { text: storyContent } : {}),
                ...(thinkingContent ? { thinking: thinkingContent } : {}),
              });
            }
          }
        }

        // Leaving play stops the reply like Stop, so the loaded tale still matches
        // the saved one; only another tale taking its place skips this.
        if (useTaleStore.getState().id !== taleId) return null;
        if (!isCurrentSession()) sendAborted = true;
        const currentLog = useTaleStore.getState().log;
        const finalGmEntry =
          currentLog.find((entry) => entry.id === gmResponseId) ?? null;
        const removeGeneratedPlaceholder = () => {
          const currentLog = useTaleStore.getState().log;
          if (currentLog.at(-1)?.id === gmResponseId) {
            removeLastLogEntry();
          }
        };
        const isEmptyAbort =
          sendAborted && !hasVisibleGeneratedText(finalGmEntry);

        try {
          const result = await persistGeneratedResponse({
            persistence,
            finalGmEntry,
            sendAborted,
            sendError: sendError ?? undefined,
            actions: persistenceActions(removeGeneratedPlaceholder),
          });
          if (result === "cancelled") return null;
          if (result === "missing") return null;
          if (isCurrentSession()) {
            if (options.retryTakes && hasVisibleGeneratedText(finalGmEntry)) {
              const take = cloneLogEntry(finalGmEntry!);
              const nextTakes = [...options.retryTakes.priorTakes, take];
              usePassageTakesStore.getState().setTakes({
                taleId,
                takes: nextTakes,
                activeIndex: nextTakes.length - 1,
                notes: trimmedSteer
                  ? { ...options.retryTakes.notes, [take.id]: trimmedSteer }
                  : options.retryTakes.notes,
              });
            } else {
              usePassageTakesStore.getState().clearTakes();
            }
          }
          replySaved =
            !sendAborted &&
            !sendError &&
            finalGmEntry !== null &&
            finalGmEntry.error === undefined;
          onSaveComplete?.();
        } catch (error) {
          if (options.retryTakes && isCurrentSession()) {
            usePassageTakesStore.getState().clearTakes();
          }
          console.error(
            isEmptyAbort
              ? "Failed to cancel aborted tale generation:"
              : "Failed to save tale:",
            error,
          );
          showSaveError();
          if (isEmptyAbort) return null;
        }

        if (sendError && !isAbortError(sendError)) {
          return finalGmEntry;
        }
        return finalGmEntry;
      } finally {
        endNarration();
        if (replySaved) scheduleStoryMemory(taleId);
      }
    },
    [
      narratorConfig,
      addLog,
      updateLogEntry,
      removeLastLogEntry,
      restoreLogEntry,
      saveTurn,
      completePendingTurn,
      retryTurn,
      retryEntry,
      undoToEntryCount,
      removeTrailingEntries,
      taleId,
      send,
      onSaveComplete,
    ],
  );

  const handleContinue = useCallback(() => {
    if (
      loading ||
      saving ||
      isStoryMemoryBackfilling(taleId) ||
      useTaleStore.getState().isLoadingOlderEntries
    ) {
      return;
    }
    if (!isModelRoleConfigured(narratorConfig)) {
      toast.error("No narrator model selected. Choose one in Settings.");
      return;
    }

    const sessionRevision = sessionRevisionRef.current;
    const runContinue = () => {
      if (
        sessionRevisionRef.current !== sessionRevision ||
        useTaleStore.getState().id !== taleId
      ) {
        return;
      }
      const { log: stateLog, oldestLoadedIndex } = useTaleStore.getState();
      if (stateLog.length === 0 && oldestLoadedIndex > 0) return;

      const lastEntry = stateLog.at(-1);
      if (!lastEntry) {
        void executeLlmSend(BEGIN_STORY_PROMPT, LogEntryMode.DIRECT, {
          continueChain: false,
          persistence: { type: "continuation" },
          sessionRevision,
        });
        return;
      }
      if (lastEntry.role === LogEntryRole.PLAYER) {
        void executeLlmSend(
          lastEntry.text,
          resolvePlayerEntryMode(
            lastEntry,
            stateLog.length === 1 && oldestLoadedIndex === 0,
          ),
          {
            persistence: { type: "continuation" },
            sessionRevision,
          },
        );
        return;
      }
      const nextText = lastEntry.text + " ";
      updateLogEntry(lastEntry.id, {
        text: nextText,
      });
      void editEntry(taleId, lastEntry.id, { text: nextText }).then(
        () =>
          executeLlmSend("", LogEntryMode.CONTINUE, {
            continueChain: true,
            persistence: { type: "continuation" },
            sessionRevision,
          }),
        (error) => {
          console.error("Failed to save edited log entry:", error);
          showSaveError();
        },
      );
    };

    const { log: initialLog, oldestLoadedIndex } = useTaleStore.getState();
    if (initialLog.length === 0 && oldestLoadedIndex > 0) {
      void ensureLogEntriesLoaded(1).then(runContinue);
      return;
    }
    runContinue();
  }, [
    loading,
    saving,
    narratorConfig,
    executeLlmSend,
    editEntry,
    taleId,
    updateLogEntry,
  ]);

  const handleSubmit = useCallback(async () => {
    if (!input.trim()) return;
    if (loading || saving || isStoryMemoryBackfilling(taleId)) return;
    if (!isModelRoleConfigured(narratorConfig)) {
      toast.error("No narrator model selected. Choose one in Settings.");
      return;
    }

    const logMode: LogEntryMode = action.type;
    const wasRolling = action.isRolling && logMode !== LogEntryMode.STORY;
    const roll = wasRolling ? rollD100() : undefined;
    const sessionRevision = sessionRevisionRef.current;
    const clearRoll = () => {
      if (!wasRolling) return;
      setAction((current) =>
        current.isRolling ? { ...current, isRolling: false } : current,
      );
    };
    const restoreRoll = () => {
      if (!wasRolling) return;
      setAction((current) => ({ ...current, isRolling: true }));
    };

    if (logMode === LogEntryMode.STORY) {
      // For "Story" Input, faux GM entry followed by continue prompt.
      const previousLogCount = useTaleStore.getState().totalLogCount;
      const lastChainId = useTaleStore.getState().log.at(-1)?.chainId;
      const storyEntry: LogEntry = {
        id: nanoid(),
        role: LogEntryRole.GM,
        text: "\n\n" + input + " ",
        mode: LogEntryMode.STORY,
        chainId: lastChainId,
        isStoryInput: true,
      };
      addLog(storyEntry);
      setInput("");
      try {
        await saveTurn(taleId, [storyEntry]);
      } catch (error) {
        console.error("Failed to save pending story entry:", error);
        removeTrailingEntries([storyEntry]);
        setInput(input);
        showSaveError();
        return;
      }
      void executeLlmSend("", LogEntryMode.CONTINUE, {
        continueChain: true,
        persistence: {
          type: "new-turn",
          pendingEntries: [storyEntry],
          leadingEntries: [storyEntry],
          cancelEntryCount: previousLogCount,
        },
        sessionRevision,
      });
    } else {
      const baseInput =
        roll !== undefined ? stripTrailingRoll(input) || input : input;
      const finalMessage =
        roll !== undefined ? `${baseInput} [Roll: ${roll}/100]` : input;
      const previousLogCount = useTaleStore.getState().totalLogCount;
      const playerEntry: LogEntry = {
        id: nanoid(),
        role: LogEntryRole.PLAYER,
        text: finalMessage,
        mode: logMode,
      };
      addLog(playerEntry);
      setInput("");
      clearRoll();
      try {
        await saveTurn(taleId, [playerEntry]);
      } catch (error) {
        console.error("Failed to save pending player entry:", error);
        removeTrailingEntries([playerEntry]);
        setInput(input);
        restoreRoll();
        showSaveError();
        return;
      }
      void executeLlmSend(finalMessage, logMode, {
        persistence: {
          type: "new-turn",
          pendingEntries: [playerEntry],
          leadingEntries: [playerEntry],
          cancelEntryCount: previousLogCount,
        },
        sessionRevision,
      });
    }
  }, [
    input,
    narratorConfig,
    loading,
    saving,
    action,
    addLog,
    saveTurn,
    executeLlmSend,
    removeTrailingEntries,
    taleId,
  ]);

  const handleRetry = useCallback(
    (steerNote?: string) => {
      if (
        loading ||
        saving ||
        isStoryMemoryBackfilling(taleId) ||
        useTaleStore.getState().isLoadingOlderEntries
      ) {
        return;
      }
      if (!isModelRoleConfigured(narratorConfig)) {
        toast.error("No narrator model selected. Choose one in Settings.");
        return;
      }

      const normalizedSteer =
        typeof steerNote === "string"
          ? steerNote.trim() || undefined
          : undefined;
      const sessionRevision = sessionRevisionRef.current;
      const runRetry = () => {
        if (
          sessionRevisionRef.current !== sessionRevision ||
          useTaleStore.getState().id !== taleId
        ) {
          return;
        }
        const { log: stateLog, oldestLoadedIndex } = useTaleStore.getState();
        if (stateLog.length < 2 && oldestLoadedIndex > 0) return;

        randomSeed();

        const lastEntry = stateLog.at(-1);
        if (!lastEntry) {
          void executeLlmSend(BEGIN_STORY_PROMPT, LogEntryMode.DIRECT, {
            continueChain: false,
            persistence: { type: "continuation" },
            sessionRevision,
            steerNote: normalizedSteer,
          });
          return;
        }
        if (lastEntry.role === LogEntryRole.PLAYER) {
          void executeLlmSend(
            lastEntry.text,
            resolvePlayerEntryMode(
              lastEntry,
              stateLog.length === 1 && oldestLoadedIndex === 0,
            ),
            {
              persistence: { type: "continuation" },
              sessionRevision,
              steerNote: normalizedSteer,
            },
          );
          return;
        }
        if (isStoryInput(lastEntry)) {
          void executeLlmSend("", LogEntryMode.CONTINUE, {
            continueChain: true,
            persistence: { type: "continuation" },
            sessionRevision,
            steerNote: normalizedSteer,
          });
          return;
        }
        const prevEntry = stateLog.at(-2);
        const buildRetryTakes = (): RetryTakeSeed | undefined => {
          const existing = usePassageTakesStore.getState().active;
          if (
            existing &&
            existing.taleId === taleId &&
            existing.takes[existing.activeIndex]?.id === lastEntry.id
          ) {
            return {
              priorTakes: existing.takes.map((take, idx) =>
                idx === existing.activeIndex ? cloneLogEntry(lastEntry) : take,
              ),
              notes: existing.notes,
            };
          }
          if (!hasVisibleGeneratedText(lastEntry)) return undefined;
          return {
            priorTakes: [cloneLogEntry(lastEntry)],
            notes: {},
          };
        };

        const retryTakes = buildRetryTakes();
        const preserveOnEmptyError = Boolean(retryTakes);
        if (
          prevEntry?.role === LogEntryRole.GM &&
          (prevEntry.chainId ?? prevEntry.id) ===
            (lastEntry.chainId ?? lastEntry.id)
        ) {
          removeLastLogEntry();
          void executeLlmSend("", LogEntryMode.CONTINUE, {
            continueChain: true,
            persistence: {
              type: "retry-entry",
              previousEntry: lastEntry,
              preserveOnEmptyError,
            },
            sessionRevision,
            steerNote: normalizedSteer,
            retryTakes,
          });
          return;
        }
        if (prevEntry?.role === LogEntryRole.PLAYER) {
          removeLastLogEntry();
          void executeLlmSend(
            prevEntry.text,
            resolvePlayerEntryMode(
              prevEntry,
              stateLog.length === 2 && oldestLoadedIndex === 0,
            ),
            {
              persistence: {
                type: "retry-turn",
                previousEntries: [prevEntry, lastEntry],
                leadingEntries: [prevEntry],
                preserveOnEmptyError,
              },
              sessionRevision,
              steerNote: normalizedSteer,
              retryTakes,
            },
          );
          return;
        }
        removeLastLogEntry();
        if (!prevEntry) {
          void executeLlmSend(BEGIN_STORY_PROMPT, LogEntryMode.DIRECT, {
            continueChain: false,
            persistence: {
              type: "retry-entry",
              previousEntry: lastEntry,
              preserveOnEmptyError: true,
            },
            sessionRevision,
            steerNote: normalizedSteer,
            retryTakes,
          });
          return;
        }
        void executeLlmSend("", LogEntryMode.CONTINUE, {
          continueChain: false,
          persistence: {
            type: "retry-entry",
            previousEntry: lastEntry,
            preserveOnEmptyError,
          },
          sessionRevision,
          steerNote: normalizedSteer,
          retryTakes,
        });
      };

      const { log: initialLog, oldestLoadedIndex } = useTaleStore.getState();
      if (initialLog.length < 2 && oldestLoadedIndex > 0) {
        void ensureLogEntriesLoaded(2).then(runRetry);
        return;
      }
      runRetry();
    },
    [
      loading,
      saving,
      taleId,
      narratorConfig,
      executeLlmSend,
      removeLastLogEntry,
      randomSeed,
    ],
  );

  const handleSelectTake = useCallback(
    async (targetIndex: number) => {
      if (
        loading ||
        saving ||
        isStoryMemoryBackfilling(taleId) ||
        swappingTakeRef.current
      ) {
        return;
      }
      const active = usePassageTakesStore.getState().active;
      if (
        !active ||
        active.taleId !== taleId ||
        targetIndex < 0 ||
        targetIndex >= active.takes.length ||
        targetIndex === active.activeIndex
      ) {
        return;
      }

      const previousIndex = active.activeIndex;
      const currentTake = active.takes[previousIndex];
      const nextTake = active.takes[targetIndex];
      const tailEntry = useTaleStore.getState().log.at(-1);
      if (!tailEntry || tailEntry.id !== currentTake.id) {
        usePassageTakesStore.getState().clearTakes();
        return;
      }

      const liveCurrentTake = cloneLogEntry(tailEntry);
      usePassageTakesStore
        .getState()
        .replaceTake(previousIndex, liveCurrentTake);

      const expectedState = getExpectedActionState(
        liveCurrentTake,
        active.takes,
      );
      const manualStateChanged =
        expectedState !== null &&
        !sameActionState(snapshotActionState(), expectedState);
      const entryToRestore = manualStateChanged
        ? stripActionState(cloneLogEntry(nextTake))
        : cloneLogEntry(nextTake);

      const sessionRevision = sessionRevisionRef.current;
      swappingTakeRef.current = true;
      removeLastLogEntry({ undoActions: !manualStateChanged });
      restoreLogEntry(entryToRestore, { replayActions: !manualStateChanged });
      usePassageTakesStore.getState().setActiveIndex(targetIndex);

      try {
        await retryEntry(taleId, liveCurrentTake, entryToRestore);
        if (
          manualStateChanged &&
          sessionRevisionRef.current === sessionRevision &&
          useTaleStore.getState().id === taleId
        ) {
          const latest = usePassageTakesStore.getState().active;
          if (latest && latest.taleId === taleId) {
            usePassageTakesStore.getState().setTakes({
              taleId,
              takes: latest.takes.map(stripActionState),
              activeIndex: latest.activeIndex,
              notes: latest.notes,
            });
          }
        }
        onSaveComplete?.();
      } catch (error) {
        console.error("Failed to switch passage take:", error);
        if (
          sessionRevisionRef.current === sessionRevision &&
          useTaleStore.getState().id === taleId
        ) {
          const liveTailId = useTaleStore.getState().log.at(-1)?.id;
          if (liveTailId === entryToRestore.id) {
            removeLastLogEntry({ undoActions: !manualStateChanged });
            restoreLogEntry(cloneLogEntry(liveCurrentTake), {
              replayActions: !manualStateChanged,
            });
            usePassageTakesStore.getState().setActiveIndex(previousIndex);
          } else {
            const latest = usePassageTakesStore.getState().active;
            const syncedIndex =
              latest && liveTailId
                ? latest.takes.findIndex((take) => take.id === liveTailId)
                : -1;
            if (syncedIndex >= 0) {
              usePassageTakesStore.getState().setActiveIndex(syncedIndex);
            } else {
              usePassageTakesStore.getState().clearTakes();
            }
          }
        }
        showSaveError();
      } finally {
        swappingTakeRef.current = false;
      }
    },
    [
      loading,
      saving,
      taleId,
      removeLastLogEntry,
      restoreLogEntry,
      retryEntry,
      onSaveComplete,
    ],
  );

  const handleUndo = useCallback(() => {
    if (loading || saving || isStoryMemoryBackfilling(taleId)) return;

    const lastEntry = useTaleStore.getState().log.at(-1);
    if (!lastEntry) return;

    usePassageTakesStore.getState().clearTakes();
    useTaleStore.getState().undo();
    void undoToEntryCount(taleId).catch((error) => {
      console.error("Failed to save undo:", error);
      showSaveError();
    });

    if (lastEntry.role !== LogEntryRole.PLAYER) {
      setInput("");
      return;
    }

    setInput(lastEntry.text);

    const restoredMode = lastEntry.mode;
    if (isRestorableActionMode(restoredMode)) {
      setAction((currentAction) => ({
        ...currentAction,
        type: restoredMode,
      }));
    }
  }, [loading, saving, taleId, undoToEntryCount]);

  const handleRedo = useCallback(() => {
    if (loading || saving || isStoryMemoryBackfilling(taleId)) return;

    const lastUndone = useTaleStore.getState().undoStack.at(-1);
    if (!lastUndone) return;

    usePassageTakesStore.getState().clearTakes();
    useTaleStore.getState().redo();
    void redoEntry(taleId, lastUndone).catch((error) => {
      console.error("Failed to save redo:", error);
      showSaveError();
    });
  }, [redoEntry, loading, saving, taleId]);

  return {
    input,
    setInput,
    action,
    setAction,
    loading,
    saving,
    handleSubmit,
    handleContinue,
    handleRetry,
    handleSelectTake,
    handleUndo,
    handleRedo,
    handleStop,
    executeLlmSend,
  };
}
