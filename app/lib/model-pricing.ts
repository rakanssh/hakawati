import type { ModelPricing } from "@/types";

export const MILLION = 1_000_000;

/** A non-negative price; saved models can still hold the catalog's numeric strings. */
export function readPrice(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number.parseFloat(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function pricePerMillion(pricing: ModelPricing | undefined): {
  input?: number;
  output?: number;
} {
  const input = readPrice(pricing?.prompt);
  const output = readPrice(pricing?.completion);
  return {
    ...(input !== undefined ? { input: input * MILLION } : {}),
    ...(output !== undefined ? { output: output * MILLION } : {}),
  };
}

export function isFreeModel(pricing: ModelPricing | undefined): boolean {
  const { input, output } = pricePerMillion(pricing);
  return input === 0 && output === 0;
}
