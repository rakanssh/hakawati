import { z } from "zod";
import { SPARK_IDEAS_PROMPT } from "@/prompts/system";
import { resolveModelRole, sendRoleChat } from "@/services/llm";
import { ResponseMode } from "@/types/api.type";
import { useTaleStore } from "@/store/useTaleStore";
import { type LogEntry, LogEntryMode, LogEntryRole } from "@/types/log.type";
import { buildContext } from "./contextBuilder";
import { stripOuterQuotes } from "./contextAssembly";
import type { ChatRequest } from "./schema";
import { lowestUtilityReasoningEffort } from "./utility-reasoning";

const SPARK_IDEA_COUNT = 3;
export const SPARK_REQUEST = `Suggest ${SPARK_IDEA_COUNT} next moves for the player character.`;
// Reasoning models share this budget between thinking and the JSON output.
const MAX_COMPLETION_TOKENS = 4000;
const MAX_PROMPT_TOKENS = 6000;
const STYLE_SAMPLE_COUNT = 4;
const STYLE_SAMPLE_MAX_CHARS = 400;

type SparkIdeaMode = LogEntryMode.DO | LogEntryMode.SAY;

export interface SparkIdea {
  mode: SparkIdeaMode;
  text: string;
}

const MODES: Record<string, SparkIdeaMode> = {
  act: LogEntryMode.DO,
  do: LogEntryMode.DO,
  speak: LogEntryMode.SAY,
  say: LogEntryMode.SAY,
};

const SparkResponseSchema = z.object({
  ideas: z.array(z.object({ mode: z.string(), text: z.string() })),
});

const MODE_NAMES: Record<SparkIdeaMode, string> = {
  [LogEntryMode.DO]: "act",
  [LogEntryMode.SAY]: "speak",
};

export function playerStyleSamples(log: readonly LogEntry[]): SparkIdea[] {
  const samples: SparkIdea[] = [];
  for (
    let index = log.length - 1;
    index >= 0 && samples.length < STYLE_SAMPLE_COUNT;
    index--
  ) {
    const { role, mode, text } = log[index];
    if (role !== LogEntryRole.PLAYER) continue;
    if (mode !== LogEntryMode.DO && mode !== LogEntryMode.SAY) continue;
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    samples.unshift({
      mode,
      text:
        clean.length > STYLE_SAMPLE_MAX_CHARS
          ? `${clean.slice(0, STYLE_SAMPLE_MAX_CHARS)}…`
          : clean,
    });
  }
  return samples;
}

export function buildSparkRequest(
  previous: readonly SparkIdea[],
  samples: readonly SparkIdea[] = [],
): string {
  const parts = [SPARK_REQUEST];
  if (samples.length) {
    const turns = samples
      .map((sample) => `- ${MODE_NAMES[sample.mode]}: ${sample.text}`)
      .join("\n");
    parts.push(`The player's recent turns, written their way:\n${turns}`);
  }
  if (previous.length) {
    const avoid = previous.map((idea) => `- ${idea.text}`).join("\n");
    parts.push(`Suggest different ones from these earlier ideas:\n${avoid}`);
  }
  return parts.join("\n\n");
}

export function parseSparkIdeas(content: string): SparkIdea[] {
  const trimmed = content.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const parsed = SparkResponseSchema.parse(
    JSON.parse(fenced ? fenced[1] : trimmed),
  );
  const ideas = parsed.ideas.flatMap((idea): SparkIdea[] => {
    const key = idea.mode.trim().toLowerCase();
    if (!Object.hasOwn(MODES, key)) return [];
    const mode = MODES[key];
    const text =
      mode === LogEntryMode.SAY ? stripOuterQuotes(idea.text) : idea.text;
    const clean = text.replace(/\s+/g, " ").trim();
    return clean ? [{ mode, text: clean }] : [];
  });
  if (!ideas.length) throw new Error("The reply had no usable ideas.");
  return ideas.slice(0, SPARK_IDEA_COUNT);
}

export async function generateSparkIdeas(
  previous: readonly SparkIdea[],
  signal?: AbortSignal,
): Promise<SparkIdea[]> {
  const { model } = resolveModelRole("utility");
  const context = await buildContext({
    model,
    systemPrompt: SPARK_IDEAS_PROMPT,
    userMessage: buildSparkRequest(
      previous,
      playerStyleSamples(useTaleStore.getState().log),
    ),
    maxCompletionTokens: MAX_COMPLETION_TOKENS,
    maxPromptTokens: MAX_PROMPT_TOKENS,
    includeAuthorNote: false,
  });
  signal?.throwIfAborted();

  const request: ChatRequest = {
    model: model.id,
    messages: context.messages,
    stream: false,
    max_tokens: MAX_COMPLETION_TOKENS,
    reasoningEffort: lowestUtilityReasoningEffort(),
    responseMode: ResponseMode.FREE_FORM,
  };
  const response = await sendRoleChat("utility", request, signal);
  return parseSparkIdeas(response.content);
}
