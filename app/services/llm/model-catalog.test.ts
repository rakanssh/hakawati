import { describe, expect, it } from "vitest";
import { pricePerMillion } from "@/lib/model-pricing";
import {
  modelListPath,
  readCatalogModel,
  readModelList,
} from "./model-catalog";

const prices = (model: Record<string, unknown>) =>
  pricePerMillion(readCatalogModel(model, "generic").pricing);

describe("model catalog", () => {
  it("reads the list envelopes compatible providers return", () => {
    const entry = { id: "a" };
    expect(readModelList({ data: [entry] })).toEqual([entry]);
    expect(readModelList({ models: [entry] })).toEqual([entry]);
    expect(readModelList([entry, "junk", null])).toEqual([entry]);
    expect(readModelList({ error: "nope" })).toEqual([]);
  });

  it("asks NanoGPT for its detailed list and OpenRouter for speech models", () => {
    expect(modelListPath("https://nano-gpt.com/api/v1")).toBe(
      "/models?detailed=true",
    );
    expect(modelListPath("https://openrouter.ai/api/v1", "speechToText")).toBe(
      "/models?output_modalities=transcription",
    );
    expect(modelListPath("https://openrouter.ai/api/v1", "textToSpeech")).toBe(
      "/models?output_modalities=speech",
    );
    expect(modelListPath("https://openrouter.ai/api/v1", "narrator")).toBe(
      "/models",
    );
    expect(modelListPath("https://api.venice.ai/api/v1")).toBe("/models");
    expect(modelListPath("not a url")).toBe("/models");
  });

  it("reads per-token prices published as strings or numbers", () => {
    expect(
      prices({ pricing: { prompt: "0.0000025", completion: "0.00001" } }),
    ).toEqual({ input: 2.5, output: 10 });
    expect(prices({ input_price: 0.000003, output_price: 0.000015 })).toEqual({
      input: 3,
      output: 15,
    });
    expect(prices({ pricing: { prompt: "0", completion: "0" } })).toEqual({
      input: 0,
      output: 0,
    });
  });

  it("reads per-million prices from the shapes that declare them", () => {
    expect(
      prices({
        pricing: {
          prompt: 0.4,
          completion: 1.6,
          cacheReadInputPer1kTokens: 0.00008,
          unit: "per_million_tokens",
        },
      }),
    ).toEqual({ input: 0.4, output: 1.6 });
    expect(
      prices({
        model_spec: {
          pricing: {
            input: { usd: 0.5, diem: 0.5 },
            output: { usd: 2, diem: 2 },
          },
        },
      }),
    ).toEqual({ input: 0.5, output: 2 });
    expect(
      prices({
        price: { input: { usd: 0.12 }, output: { usd: 0.37 } },
        pricing: { prompt: 0.12, completion: 0.37 },
      }),
    ).toEqual({ input: 0.12, output: 0.37 });
    expect(
      prices({
        metadata: { pricing: { input_tokens: 0.9, output_tokens: 4 } },
      }),
    ).toEqual({ input: 0.9, output: 4 });
    expect(
      prices({
        pricing: {
          input: 0.06,
          output: 0.36,
          prompt: "0.00000006",
          completion: "0.00000036",
        },
      }),
    ).toEqual({ input: 0.06, output: 0.36 });
  });

  it("leaves out unknown and variable prices", () => {
    expect(
      readCatalogModel(
        { id: "router", pricing: { prompt: "-1", completion: "-1" } },
        "openrouter",
      ).pricing,
    ).toBeUndefined();
    expect(readCatalogModel({ id: "bare" }, "generic").pricing).toBeUndefined();
    expect(
      prices({ pricing: { note: "per_request", unit: "per_million_tokens" } }),
    ).toEqual({});
  });

  it("reads limits, abilities and thinking levels from a model spec", () => {
    const model = readCatalogModel(
      {
        id: "deepseek-v4-flash",
        context_length: 1000000,
        model_spec: {
          name: "DeepSeek V4 Flash",
          availableContextTokens: 1000000,
          maxCompletionTokens: 262144,
          capabilities: {
            supportsFunctionCalling: true,
            supportsReasoning: true,
            supportsReasoningEffort: true,
            reasoningEffortOptions: ["none", "low", "medium", "high"],
            defaultReasoningEffort: "low",
            supportsResponseSchema: true,
            supportsVision: false,
          },
        },
      },
      "generic",
    );
    expect(model).toEqual({
      id: "deepseek-v4-flash",
      name: "DeepSeek V4 Flash",
      contextLength: 1000000,
      maxOutputTokens: 262144,
      supportsToolCalls: true,
      supportsImages: false,
      supportsResponseFormat: true,
      reasoning: {
        supportedEfforts: ["none", "low", "medium", "high"],
        defaultEffort: "low",
      },
    });
  });

  it("reads abilities and thinking levels from a capabilities object", () => {
    const model = readCatalogModel(
      {
        id: "qwen/qwen3.7-plus",
        name: "Qwen 3.7 Plus",
        context_length: 991808,
        max_output_tokens: 65536,
        capabilities: {
          vision: true,
          reasoning: true,
          tool_calling: true,
          structured_output: false,
        },
        reasoning_efforts: ["none", "high"],
      },
      "generic",
    );
    expect(model).toMatchObject({
      supportsToolCalls: true,
      supportsImages: true,
      supportsResponseFormat: false,
      maxOutputTokens: 65536,
      reasoning: { supportedEfforts: ["none", "high"] },
    });
  });

  it("reads context sizes under their other published names", () => {
    for (const entry of [
      { context_window: 131072 },
      { max_context_length: 131072 },
      { metadata: { context_length: 131072 } },
    ]) {
      expect(
        readCatalogModel({ id: "m", ...entry }, "generic").contextLength,
      ).toBe(131072);
    }
  });

  it("prefers advertised parameters and modalities over capability flags", () => {
    const model = readCatalogModel(
      {
        id: "m",
        supported_parameters: ["temperature"],
        architecture: { input_modalities: ["text"] },
        capabilities: { tool_calling: true, vision: true },
      },
      "generic",
    );
    expect(model.supportsToolCalls).toBe(false);
    expect(model.supportsImages).toBe(false);
  });
});
