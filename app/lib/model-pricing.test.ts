import { describe, expect, it } from "vitest";
import { isFreeModel, pricePerMillion, readPrice } from "./model-pricing";

describe("model pricing", () => {
  it("reads numbers and the numeric strings older saved models hold", () => {
    expect(readPrice(0.5)).toBe(0.5);
    expect(readPrice("0.0000025")).toBe(0.0000025);
    expect(readPrice("-1")).toBeUndefined();
    expect(readPrice("")).toBeUndefined();
    expect(readPrice(null)).toBeUndefined();
  });

  it("converts per-token prices to per million", () => {
    expect(pricePerMillion({ prompt: 0.0000025, completion: 0.00001 })).toEqual(
      { input: 2.5, output: 10 },
    );
    expect(pricePerMillion({ completion: 0.000002 })).toEqual({ output: 2 });
    expect(pricePerMillion(undefined)).toEqual({});
  });

  it("calls a model free only when both prices are zero", () => {
    expect(isFreeModel({ prompt: 0, completion: 0 })).toBe(true);
    expect(isFreeModel({ prompt: 0 })).toBe(false);
    expect(isFreeModel(undefined)).toBe(false);
  });
});
