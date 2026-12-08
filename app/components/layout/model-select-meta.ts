import { pricePerMillion, readPrice } from "@/lib/model-pricing";
import type { LLMModel, ModelRole } from "@/types";

function formatUSD(value: number, maximumFractionDigits: number) {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits,
  }).format(value);
}

/** Speech models priced per audio unit rather than per token. */
function audioUnitPrice(role: ModelRole, model: LLMModel) {
  if (role !== "speechToText" && role !== "textToSpeech") return undefined;
  const prompt = readPrice(model.pricing?.prompt);
  const completion = readPrice(model.pricing?.completion);
  return prompt && !completion && !((model.contextLength ?? 0) > 0)
    ? prompt
    : undefined;
}

export function getModelMetaLabels(m: LLMModel, role: ModelRole): string[] {
  const meta: string[] = [];
  if (m.contextLength !== undefined && m.contextLength > 0) {
    meta.push(`${m.contextLength.toLocaleString()} tk`);
  }

  const audio = audioUnitPrice(role, m);
  if (audio !== undefined) return [...meta, `Audio ${formatUSD(audio, 6)}`];

  const { input, output } = pricePerMillion(m.pricing);
  if (input !== undefined) meta.push(`In ${formatUSD(input, 3)}/M`);
  if (output !== undefined) meta.push(`Out ${formatUSD(output, 3)}/M`);
  return meta;
}
