import { getActiveStoryMemoryPrompt } from "@/prompts";
import { STORY_MEMORY_FOLD_PROMPT } from "@/prompts/system";
import { cleanMemoryText, isEmptyNarrationEntry } from "@/lib/story-memory";
import { useSettingsStore } from "@/store/useSettingsStore";
import {
  type LLMAction,
  LogEntry,
  LogEntryMode,
  LogEntryRole,
} from "@/types/log.type";
import { ReasoningEffort, ResponseMode } from "@/types";
import {
  lowerRoleReasoningEffort,
  resolveModelRole,
  sendRoleChat,
} from "@/services/llm";
import { injectMode } from "./contextAssembly";
import { ChatMessage } from "./schema";

export const SUMMARY_OUTPUT_TOKENS = 1500;
export const FOLD_OUTPUT_TOKENS = 2000;
export const MAX_CHUNK_INPUT_TOKENS = 12_000;
const CONTEXT_OVERHEAD_TOKENS = 2_400;

export interface ChapterSummaryRequest {
  plot?: string;
  earlierSummaries: readonly string[];
  entries: readonly LogEntry[];
  compact?: boolean;
}

export interface FoldSummariesRequest {
  plot?: string;
  summaries: readonly string[];
}

export function memoryChunkInputBudget(): number {
  const { model } = resolveModelRole("utility");
  const limit =
    model.contextLength && model.contextLength > 0
      ? model.contextLength
      : useSettingsStore.getState().contextWindow;
  const helperRoom = limit - SUMMARY_OUTPUT_TOKENS - CONTEXT_OVERHEAD_TOKENS;
  return Math.max(1000, Math.min(MAX_CHUNK_INPUT_TOKENS, helperRoom));
}

function formatAction(action: LLMAction): string | null {
  switch (action.type) {
    case "MODIFY_STAT": {
      if (!action.payload.name || action.payload.value === undefined) {
        return null;
      }
      const sign = action.payload.value >= 0 ? "+" : "";
      return `${action.payload.name} ${sign}${action.payload.value}`;
    }
    case "ADD_TO_STATS":
      return action.payload.name ? `Added stat ${action.payload.name}` : null;
    case "ADD_TO_INVENTORY":
      return action.payload.item ? `Gained ${action.payload.item}` : null;
    case "REMOVE_FROM_INVENTORY":
      return action.payload.item ? `Lost ${action.payload.item}` : null;
    default:
      return null;
  }
}

export function formatEntriesForSummary(entries: readonly LogEntry[]): string {
  const sections: string[] = [];
  let i = 0;

  while (i < entries.length) {
    const entry = entries[i];
    if (entry.role === LogEntryRole.PLAYER) {
      if (entry.mode !== LogEntryMode.CONTINUE) {
        const text = injectMode(entry.text, entry.mode).trim();
        if (text) sections.push(`[Player]\n${text}`);
      }
      i += 1;
      continue;
    }

    const chainKey = entry.chainId ?? entry.id;
    let combinedText = "";
    const actionNotes: string[] = [];
    while (
      i < entries.length &&
      entries[i].role === LogEntryRole.GM &&
      (entries[i].chainId ?? entries[i].id) === chainKey
    ) {
      const segment = entries[i];
      if (!isEmptyNarrationEntry(segment)) {
        combinedText += segment.text;
      }
      if (segment.actions?.length) {
        for (const action of segment.actions) {
          const note = formatAction(action);
          if (note) actionNotes.push(note);
        }
      }
      i += 1;
    }

    const trimmed = combinedText.trim();
    if (trimmed) {
      const actionLine = actionNotes.length
        ? `\n[Changes: ${actionNotes.join("; ")}]`
        : "";
      sections.push(`[Story]\n${trimmed}${actionLine}`);
    }
  }

  return sections.join("\n\n");
}

export function buildChapterSummaryMessages(
  request: ChapterSummaryRequest,
): ChatMessage[] {
  const parts: string[] = [];
  if (request.plot?.trim()) {
    parts.push(`Plot:\n${request.plot.trim()}`);
  }
  if (request.earlierSummaries.length > 0) {
    parts.push(
      `Earlier in the story:\n\n${request.earlierSummaries.join("\n\n")}`,
    );
  }
  const formatted = formatEntriesForSummary(request.entries);
  parts.push(`Passages to summarize:\n\n${formatted}`);
  if (request.compact) {
    parts.push("Keep the summary to one brief paragraph.");
  }

  return [
    { role: "system", content: getActiveStoryMemoryPrompt() },
    { role: "user", content: parts.join("\n\n") },
  ];
}

export function buildFoldSummaryMessages(
  request: FoldSummariesRequest,
): ChatMessage[] {
  const parts: string[] = [];
  if (request.plot?.trim()) {
    parts.push(`Plot:\n${request.plot.trim()}`);
  }
  parts.push(
    `Earlier summaries to condense:\n\n${request.summaries.join("\n\n")}`,
  );
  return [
    { role: "system", content: STORY_MEMORY_FOLD_PROMPT },
    { role: "user", content: parts.join("\n\n") },
  ];
}

// Only step down reasoning effort when the user explicitly configured one;
// leaving "Model default" untouched avoids strict-routing errors on OpenRouter.
function safeUtilityReasoningEffort(): ReasoningEffort | undefined {
  const configured =
    useSettingsStore.getState().modelRoles.utility.reasoningEffort;
  if (configured === undefined) return undefined;
  let lowest: ReasoningEffort | undefined;
  for (
    let next = lowerRoleReasoningEffort("utility", configured);
    next !== undefined && next !== lowest;
    next = lowerRoleReasoningEffort("utility", next)
  ) {
    lowest = next;
  }
  return lowest ?? configured;
}

export async function generateChapterSummary(
  request: ChapterSummaryRequest,
  signal?: AbortSignal,
): Promise<string> {
  const { model } = resolveModelRole("utility");
  const messages = buildChapterSummaryMessages(request);
  const response = await sendRoleChat(
    "utility",
    {
      model: model.id,
      messages,
      stream: false,
      max_tokens: SUMMARY_OUTPUT_TOKENS,
      reasoningEffort: safeUtilityReasoningEffort(),
      responseMode: ResponseMode.FREE_FORM,
    },
    signal,
  );
  const cleaned = cleanMemoryText(response.content);
  if (!cleaned) {
    throw new Error("Story compaction reply was empty.");
  }
  return cleaned;
}

export async function foldChaptersSummary(
  request: FoldSummariesRequest,
  signal?: AbortSignal,
): Promise<string> {
  const { model } = resolveModelRole("utility");
  const messages = buildFoldSummaryMessages(request);
  const response = await sendRoleChat(
    "utility",
    {
      model: model.id,
      messages,
      stream: false,
      max_tokens: FOLD_OUTPUT_TOKENS,
      reasoningEffort: safeUtilityReasoningEffort(),
      responseMode: ResponseMode.FREE_FORM,
    },
    signal,
  );
  const cleaned = cleanMemoryText(response.content);
  if (!cleaned) {
    throw new Error("Story compaction fold reply was empty.");
  }
  return cleaned;
}
