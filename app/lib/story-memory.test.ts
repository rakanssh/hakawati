import { describe, expect, it } from "vitest";
import { LogEntryMode, LogEntryRole, type LogEntry } from "@/types/log.type";
import {
  canApplyMemoryWrite,
  cleanMemoryText,
  findEnclosingChapter,
  formatMemoryBlock,
  groupAtomicLogBlocks,
  isMeaningfulTextChange,
  readMemory,
  sameMemory,
  type IndexedMemoryChapter,
} from "./story-memory";

const entry = (
  id: string,
  role: LogEntryRole,
  text: string,
  extra: Partial<LogEntry> = {},
): LogEntry => ({ id, role, mode: LogEntryMode.DO, text, ...extra });

describe("story memory helpers", () => {
  it("validates and compares stored chapter memories", () => {
    expect(readMemory({})).toBeUndefined();
    expect(readMemory({ memory: { fromId: "", text: "Hi" } })).toBeUndefined();
    expect(
      readMemory({ memory: { fromId: "p0", text: "   " } }),
    ).toBeUndefined();
    const valid = readMemory({
      memory: { fromId: "p0", text: "Morning at the bakery.", stale: true },
    });
    expect(valid).toEqual({
      fromId: "p0",
      text: "Morning at the bakery.",
      stale: true,
    });
    expect(sameMemory(valid, { ...valid! })).toBe(true);
    expect(sameMemory(valid, { ...valid!, stale: false })).toBe(false);
  });

  it("cleans prose replies by stripping fences, headings, and excess blank lines", () => {
    expect(
      cleanMemoryText(
        "```markdown\n# Chapter 1\n## Earlier\n\nNadia opened the shop.\n\n\n\nTariq brought tea.\n```",
      ),
    ).toBe("Nadia opened the shop.\n\nTariq brought tea.");
  });

  it("formats non-empty chapters under the Story so far header", () => {
    expect(
      formatMemoryBlock([
        { text: "First stretch." },
        { text: "Second stretch." },
      ]),
    ).toBe("**Story so far:**\n\nFirst stretch.\n\nSecond stretch.");
  });

  it("finds the chapter enclosing a given entry index", () => {
    const chapters: IndexedMemoryChapter[] = [
      {
        endEntryId: "g2",
        endIndex: 5,
        fromId: "p0",
        startIndex: 0,
        text: "First.",
      },
      {
        endEntryId: "g5",
        endIndex: 11,
        fromId: "p3",
        startIndex: 6,
        text: "Second.",
      },
    ];
    expect(findEnclosingChapter(chapters, 0)?.endEntryId).toBe("g2");
    expect(findEnclosingChapter(chapters, 5)?.endEntryId).toBe("g2");
    expect(findEnclosingChapter(chapters, 6)?.endEntryId).toBe("g5");
    expect(findEnclosingChapter(chapters, 12)).toBeUndefined();
  });

  it("checks conditional memory writes against current chapter state", () => {
    const target = entry("g1", LogEntryRole.GM, "Rain fell.");
    expect(
      canApplyMemoryWrite(target, {
        entryId: "g1",
        expected: undefined,
        next: { fromId: "p0", text: "Rain fell." },
      }),
    ).toBe(true);
    expect(
      canApplyMemoryWrite(target, {
        entryId: "g1",
        expected: { fromId: "p0", text: "Old" },
        next: { fromId: "p0", text: "New" },
      }),
    ).toBe(false);
  });

  it("pairs Story inputs with their answering continuation while keeping long Continue chains cuttable", () => {
    const log = [
      entry("g0", LogEntryRole.GM, "Opening.", { chainId: "c1" }),
      entry("g1-story", LogEntryRole.GM, " Nadia smiles.", {
        chainId: "c1",
        isStoryInput: true,
      }),
      entry("g1-reply", LogEntryRole.GM, " Come inside.", { chainId: "c1" }),
      entry("g2-cont", LogEntryRole.GM, " The kettle whistles.", {
        chainId: "c1",
      }),
      entry("p1", LogEntryRole.PLAYER, "I step in."),
      entry("g3", LogEntryRole.GM, "Warm air greets you.", { chainId: "c2" }),
    ];
    const blocks = groupAtomicLogBlocks(log);
    expect(
      blocks.map((block) => ({
        ids: block.entries.map((item) => item.id),
        hasNarration: block.hasNarration,
      })),
    ).toEqual([
      { ids: ["g0"], hasNarration: true },
      { ids: ["g1-story", "g1-reply"], hasNarration: true },
      { ids: ["g2-cont"], hasNarration: true },
      { ids: ["p1", "g3"], hasNarration: true },
    ]);
  });

  it("ignores whitespace-only edits", () => {
    expect(isMeaningfulTextChange("Hello.", "Hello. ")).toBe(false);
    expect(isMeaningfulTextChange("Hello.", "Hello!")).toBe(true);
  });
});
