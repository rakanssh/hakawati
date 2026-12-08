import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPassageHighlight, revealPassage } from "./reveal-passage";

class FakeHighlight {
  ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

describe("revealPassage", () => {
  const highlights = new Map<string, FakeHighlight>();

  beforeEach(() => {
    highlights.clear();
    vi.stubGlobal("CSS", {
      escape: (value: string) => value,
      highlights,
    });
    vi.stubGlobal("Highlight", FakeHighlight);
    Element.prototype.scrollIntoView = vi.fn();
    document.body.innerHTML = `
      <p data-story-segment-id="a">The <b>Alba</b>tross dives.</p>
      <p data-story-segment-id="a">Another albatross.</p>
      <div data-log-entry-id="b">Nothing here.</div>`;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("marks every match in the passage, even across formatting", () => {
    expect(revealPassage("a", { highlight: " ALBATROSS " })).toBe(true);

    const ranges = highlights.get("passage-match")?.ranges ?? [];
    expect(ranges.map((range) => range.toString())).toEqual([
      "Albatross",
      "albatross",
    ]);
    expect(document.querySelectorAll("[data-passage-flash]").length).toBe(2);
  });

  it("clears the marks when nothing matches and when asked", () => {
    revealPassage("a", { highlight: "albatross" });
    revealPassage("b", { highlight: "albatross" });
    expect(highlights.has("passage-match")).toBe(false);

    revealPassage("a", { highlight: "albatross" });
    clearPassageHighlight();
    expect(highlights.has("passage-match")).toBe(false);
  });

  it("reports a passage that is not on screen", () => {
    expect(revealPassage("missing")).toBe(false);
  });
});
