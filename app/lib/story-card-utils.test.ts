import { describe, expect, it } from "vitest";
import { textMatchesTrigger } from "./story-card-utils";

const matches = (text: string, trigger: string) =>
  textMatchesTrigger(text.toLowerCase(), trigger);

describe("textMatchesTrigger", () => {
  it("matches Latin triggers only as whole words", () => {
    expect(matches("Ali waits by the gate.", "Ali")).toBe(true);
    expect(matches("ALI!", "ali")).toBe(true);
    expect(matches("Ali's map", "Ali")).toBe(true);
    expect(matches("Ali’s map", "Ali")).toBe(true);
    expect(matches("(Ali)", "Ali")).toBe(true);
    expect(matches("The quality is poor.", "Ali")).toBe(false);
    expect(matches("Alive at last.", "Ali")).toBe(false);
    expect(matches("Her voice cracks.", "ice")).toBe(false);
    expect(matches("An ice-cold wind.", "ice")).toBe(true);
  });

  it("lets plural endings through", () => {
    expect(matches("Dragons circle overhead.", "dragon")).toBe(true);
    expect(matches("Two boxes sit open.", "box")).toBe(true);
    expect(matches("Dragonfly wings.", "dragon")).toBe(false);
  });

  it("matches multi-word triggers and trims padded Latin triggers", () => {
    expect(matches("The Black Gate opens.", "black gate")).toBe(true);
    expect(matches("The black gates open.", "black gate")).toBe(true);
    expect(matches("Then Ali left.", " Ali ")).toBe(true);
  });

  it("only checks word edges that are letters or digits", () => {
    expect(matches("dr.smith arrives", "Dr.")).toBe(true);
    expect(matches("r2 beeps", "R2")).toBe(true);
    expect(matches("r2d2 beeps", "R2")).toBe(false);
  });

  it("matches Greek and Cyrillic as whole words", () => {
    expect(matches("Кот спит.", "кот")).toBe(true);
    expect(matches("Который час?", "кот")).toBe(false);
    expect(matches("Ο Οδυσσέας φεύγει.", "Οδυσσέας")).toBe(true);
  });

  it("keeps substring matching for Arabic and CJK", () => {
    expect(matches("أخذ والسيف معه", "السيف")).toBe(true);
    expect(matches("سلم عليه", "علي")).toBe(true);
    expect(matches("سلم عليه", " علي ")).toBe(false);
    expect(matches("我在東京", "東京")).toBe(true);
  });

  it("handles characters outside the Basic Multilingual Plane", () => {
    expect(matches("😀ali waves", "Ali")).toBe(true);
    expect(matches("𝒜ali waves", "Ali")).toBe(false);
  });

  it("ignores empty triggers", () => {
    expect(matches("anything", "")).toBe(false);
    expect(matches("anything", "   ")).toBe(false);
  });
});
