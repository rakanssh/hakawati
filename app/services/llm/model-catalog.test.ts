import { describe, expect, it } from "vitest";
import { MILLION } from "@/lib/model-pricing";
import {
  modelListPath,
  readCatalogModel,
  readModelList,
} from "./model-catalog";

const pricing = (model: Record<string, unknown>) =>
  readCatalogModel({ id: "m", ...model }, "generic").pricing;
const perMillion = (input: number, output: number) => ({
  prompt: input / MILLION,
  completion: output / MILLION,
});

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

  it("reads per-token prices", () => {
    expect(
      pricing({ pricing: { prompt: "0.0000025", completion: "0.00001" } }),
    ).toEqual({ prompt: 0.0000025, completion: 0.00001 });
    expect(pricing({ input_price: 0.000003, output_price: 0.000015 })).toEqual({
      prompt: 0.000003,
      completion: 0.000015,
    });
  });

  it("reads per-million prices from the shapes that declare them", () => {
    expect(
      pricing({
        pricing: {
          prompt: 0.4,
          completion: 1.6,
          cacheReadInputPer1kTokens: 0.00008,
          unit: "per_million_tokens",
        },
      }),
    ).toEqual(perMillion(0.4, 1.6));
    expect(
      pricing({
        model_spec: {
          pricing: {
            input: { usd: 0.5, diem: 0.5 },
            output: { usd: 2, diem: 2 },
          },
        },
      }),
    ).toEqual(perMillion(0.5, 2));
    expect(
      pricing({
        price: { input: { usd: 0.12 }, output: { usd: 0.37 } },
        pricing: { prompt: 0.12, completion: 0.37 },
      }),
    ).toEqual(perMillion(0.12, 0.37));
    expect(
      pricing({
        metadata: { pricing: { input_tokens: 0.9, output_tokens: 4 } },
      }),
    ).toEqual(perMillion(0.9, 4));
    expect(
      pricing({
        pricing: {
          input: 0.06,
          output: 0.36,
          prompt: "0.00000006",
          completion: "0.00000036",
        },
      }),
    ).toEqual(perMillion(0.06, 0.36));
  });

  it("leaves out prices a model doesn't publish", () => {
    expect(pricing({})).toBeUndefined();
    expect(
      pricing({ pricing: { note: "per_request", unit: "per_million_tokens" } }),
    ).toBeUndefined();
  });

  it("reads limits and abilities from a model spec", () => {
    expect(
      readCatalogModel(
        {
          id: "deepseek-v4-flash",
          model_spec: {
            name: "DeepSeek V4 Flash",
            availableContextTokens: 1000000,
            maxCompletionTokens: 262144,
            capabilities: {
              supportsFunctionCalling: true,
              supportsResponseSchema: true,
              supportsVision: false,
            },
          },
        },
        "generic",
      ),
    ).toEqual({
      id: "deepseek-v4-flash",
      name: "DeepSeek V4 Flash",
      contextLength: 1000000,
      maxOutputTokens: 262144,
      supportsToolCalls: true,
      supportsImages: false,
      supportsResponseFormat: true,
    });
  });

  it("reads abilities from a capabilities object, with thinking levels", () => {
    const model = readCatalogModel(
      {
        id: "qwen/qwen3.7-plus",
        name: "Qwen 3.7 Plus",
        context_length: 991808,
        max_output_tokens: 65536,
        capabilities: {
          vision: true,
          tool_calling: true,
          structured_output: false,
        },
        reasoning_efforts: ["none", "high"],
      },
      "generic",
    );
    expect(model).toEqual({
      id: "qwen/qwen3.7-plus",
      name: "Qwen 3.7 Plus",
      contextLength: 991808,
      maxOutputTokens: 65536,
      supportsToolCalls: true,
      supportsImages: true,
      supportsResponseFormat: false,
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
