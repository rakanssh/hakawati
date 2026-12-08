import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasTextSelection,
  quoteForChat,
  readPassageSelection,
  storyCardTitleFrom,
} from "./text-selection";

const select = (node: Node, start: number, end: number) => {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
};

describe("passage selections", () => {
  let log: HTMLDivElement;
  let outside: HTMLParagraphElement;

  beforeEach(() => {
    Range.prototype.getBoundingClientRect = () => new DOMRect(10, 20, 30, 40);
    log = document.createElement("div");
    log.innerHTML =
      "<p>A woman with a silver umbrella.</p><div contenteditable='true'>Draft text</div>";
    outside = document.createElement("p");
    outside.textContent = "Elsewhere";
    document.body.append(log, outside);
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    log.remove();
    outside.remove();
  });

  it("reads a selection inside the log", () => {
    select(log.querySelector("p")!.firstChild!, 15, 30);

    expect(hasTextSelection()).toBe(true);
    expect(readPassageSelection(log)).toMatchObject({
      text: "silver umbrella",
      rect: { x: 10, y: 20 },
    });
  });

  it("ignores collapsed, outside and editable selections", () => {
    select(log.querySelector("p")!.firstChild!, 4, 4);
    expect(hasTextSelection()).toBe(false);
    expect(readPassageSelection(log)).toBeNull();

    select(outside.firstChild!, 0, 9);
    expect(readPassageSelection(log)).toBeNull();

    select(log.querySelector("[contenteditable]")!.firstChild!, 0, 5);
    expect(readPassageSelection(log)).toBeNull();
  });
});

describe("storyCardTitleFrom", () => {
  it("uses short single-line selections as titles", () => {
    expect(storyCardTitleFrom("  silver   umbrella ")).toBe("silver umbrella");
  });

  it("skips multi-line and long selections", () => {
    expect(storyCardTitleFrom("first line\nsecond line")).toBeNull();
    expect(storyCardTitleFrom("word ".repeat(20))).toBeNull();
  });
});

describe("quoteForChat", () => {
  it("quotes each line and leaves room to type", () => {
    expect(quoteForChat("One line.\n\nAnother.", "")).toBe(
      "> One line.\n>\n> Another.\n\n",
    );
  });

  it("keeps what was already typed", () => {
    expect(quoteForChat("A ship.", "Who is this?  ")).toBe(
      "Who is this?\n\n> A ship.\n\n",
    );
  });
});
