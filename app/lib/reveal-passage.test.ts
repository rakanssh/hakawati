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
      <p><span data-story-segment-id="a">The albatross </span><em><span data-story-segment-id="a">dives</span></em><span data-story-segment-id="a">.</span></p>
      <p><span data-story-segment-id="a">Another Albatross.</span></p>
      <div data-log-entry-id="b"><p>The <strong>Alba</strong>tross lands.</p></div>
      <div data-log-entry-id="c"><p>Nothing here.</p></div>`;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  const marked = () =>
    (highlights.get("passage-match")?.ranges ?? []).map((range) =>
      range.toString(),
    );

  it("marks every match in a passage's text runs", () => {
    expect(revealPassage("a", { highlight: " ALBATROSS " })).toBe(true);

    expect(marked()).toEqual(["albatross", "Albatross"]);
    expect(document.querySelectorAll("[data-passage-flash]").length).toBe(4);
  });

  it("marks a match across formatting in an entry", () => {
    expect(revealPassage("b", { highlight: "albatross" })).toBe(true);

    expect(marked()).toEqual(["Albatross"]);
  });

  it("clears the marks when nothing matches and when asked", () => {
    revealPassage("a", { highlight: "albatross" });
    revealPassage("c", { highlight: "albatross" });
    expect(highlights.has("passage-match")).toBe(false);

    revealPassage("a", { highlight: "albatross" });
    clearPassageHighlight();
    expect(highlights.has("passage-match")).toBe(false);
  });

  it("reports a passage that is not on screen", () => {
    expect(revealPassage("missing")).toBe(false);
  });
});
