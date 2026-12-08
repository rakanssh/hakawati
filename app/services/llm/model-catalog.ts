import { MILLION, readPrice } from "@/lib/model-pricing";
import { asRecord } from "@/lib/utils";
import {
  readReasoningCapabilities,
  type ReasoningProvider,
} from "@/lib/reasoning";
import type { LLMModel, ModelPricing, ModelRole } from "@/types";

type Entry = Record<string, unknown>;

const TOOL_PARAMETERS = ["tools", "tool_choice", "tool_calls", "function_call"];
const VOICE_KEYS = ["supported_voices", "supportedVoices", "voices"];

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
}

function flag(...values: unknown[]): boolean | undefined {
  return values.find((value): value is boolean => typeof value === "boolean");
}

function positive(...values: unknown[]): number | undefined {
  return values.find(
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value) && value > 0,
  );
}

function text(...values: unknown[]): string | undefined {
  return values.find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

function readVoices(model: Entry): string[] | undefined {
  for (const key of VOICE_KEYS) {
    const voices = strings(model[key])?.filter((voice) => voice.trim());
    if (voices?.length) return [...new Set(voices)];
  }
  return undefined;
}

function scaled(
  input: unknown,
  output: unknown,
  tokens: number,
): ModelPricing | undefined {
  const prompt = readPrice(input);
  const completion = readPrice(output);
  if (prompt === undefined && completion === undefined) return undefined;
  return {
    ...(prompt !== undefined ? { prompt: prompt / tokens } : {}),
    ...(completion !== undefined ? { completion: completion / tokens } : {}),
  };
}

/**
 * Catalogs reuse field names with different units (`pricing.prompt` is per token on
 * OpenRouter but per million on NanoGPT and Chutes), so explicit shapes are read first.
 */
function readModelPricing(model: Entry): ModelPricing | undefined {
  const pricing = asRecord(model.pricing);
  const usd =
    asRecord(asRecord(model.model_spec)?.pricing) ?? asRecord(model.price);
  const metadata = asRecord(asRecord(model.metadata)?.pricing);
  return (
    (pricing?.unit === "per_million_tokens"
      ? scaled(pricing.prompt, pricing.completion, MILLION)
      : undefined) ??
    scaled(asRecord(usd?.input)?.usd, asRecord(usd?.output)?.usd, MILLION) ??
    scaled(metadata?.input_tokens, metadata?.output_tokens, MILLION) ??
    scaled(pricing?.input, pricing?.output, MILLION) ??
    scaled(pricing?.prompt, pricing?.completion, 1) ??
    scaled(model.input_price, model.output_price, 1)
  );
}

function hostname(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return "";
  }
}

/** OpenRouter lists speech models by output; NanoGPT includes prices and capabilities only on request. */
export function modelListPath(baseUrl: string, role?: ModelRole): string {
  switch (hostname(baseUrl)) {
    case "openrouter.ai":
      return role === "speechToText"
        ? "/models?output_modalities=transcription"
        : role === "textToSpeech"
          ? "/models?output_modalities=speech"
          : "/models";
    case "nano-gpt.com":
      return "/models?detailed=true";
    default:
      return "/models";
  }
}

/** The entries of a models list, in the envelopes compatible providers use. */
export function readModelList(json: unknown): Entry[] {
  const body = asRecord(json);
  const list: unknown[] = Array.isArray(json)
    ? json
    : Array.isArray(body?.data)
      ? body.data
      : Array.isArray(body?.models)
        ? body.models
        : [];
  return list.map(asRecord).filter((entry) => entry !== undefined);
}

export function readCatalogModel(
  model: Entry,
  provider: ReasoningProvider,
): LLMModel {
  const spec = asRecord(model.model_spec);
  const specCapabilities = asRecord(spec?.capabilities);
  const capabilities = asRecord(model.capabilities);
  const supportedParameters = strings(model.supported_parameters);
  const inputModalities = strings(
    asRecord(model.architecture)?.input_modalities ?? model.input_modalities,
  );
  const supportsToolCalls = supportedParameters
    ? supportedParameters.some((param) => TOOL_PARAMETERS.includes(param))
    : flag(
        specCapabilities?.supportsFunctionCalling,
        capabilities?.tool_calling,
        capabilities?.function_calling,
      );
  const supportsImages = inputModalities
    ? inputModalities.includes("image")
    : flag(specCapabilities?.supportsVision, capabilities?.vision);
  const supportsResponseFormat = supportedParameters
    ? supportedParameters.includes("response_format")
    : flag(
        specCapabilities?.supportsResponseSchema,
        capabilities?.structured_output,
      );
  const contextLength = positive(
    model.context_length,
    model.contextLength,
    model.context_window,
    model.max_context_length,
    spec?.availableContextTokens,
    asRecord(model.metadata)?.context_length,
  );
  const maxOutputTokens = positive(
    asRecord(model.top_provider)?.max_completion_tokens,
    model.max_output_tokens,
    model.max_completion_tokens,
    model.max_output_length,
    spec?.maxCompletionTokens,
  );
  const id = text(model.id, model.name) ?? "unknown";
  const pricing = readModelPricing(model);
  const reasoning = readReasoningCapabilities(model, provider);
  const supportedVoices = readVoices(model);

  return {
    id,
    name: text(model.name, spec?.name) ?? id,
    ...(contextLength ? { contextLength } : {}),
    ...(pricing ? { pricing } : {}),
    ...(supportsResponseFormat !== undefined ? { supportsResponseFormat } : {}),
    ...(supportsToolCalls !== undefined ? { supportsToolCalls } : {}),
    ...(supportsImages !== undefined ? { supportsImages } : {}),
    ...(supportedVoices ? { supportedVoices } : {}),
    ...(supportedParameters ? { supportedParameters } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
  };
}
