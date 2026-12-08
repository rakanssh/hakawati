import { beforeEach, describe, expect, it, vi } from "vitest";
import { LogEntryRole, type LogEntry } from "@/types/log.type";

vi.mock("@/repositories/tale.repository", () => ({ searchLogText: vi.fn() }));
vi.mock("@/lib/reveal-passage", () => ({ revealPassage: vi.fn() }));
vi.mock("./tale-log", () => ({ ensureIndexLoaded: vi.fn() }));
vi.mock("@/prompts", () => ({ getActiveStorytellerPrompt: () => "" }));

import { searchLogText } from "@/repositories/tale.repository";
import { revealPassage } from "@/lib/reveal-passage";
import { useTaleStore } from "@/store/useTaleStore";
import { ensureIndexLoaded } from "./tale-log";
import { goToLogEntry, searchTale } from "./tale-search";

const entry = (id: string, text: string): LogEntry => ({
  id,
  role: LogEntryRole.GM,
  text,
});

describe("searching a tale", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
      callback();
      return 0;
    });
    useTaleStore.setState({
      id: "tale",
      log: [
        entry("a", "The Albatross lands."),
        entry("b", "Rain."),
        entry("c", "An albatross circles."),
      ],
      oldestLoadedIndex: 40,
    });
    vi.mocked(searchLogText).mockResolvedValue([
      { index: 30, entry: entry("old-2", "albatross") },
      { index: 12, entry: entry("old-1", "albatross") },
    ]);
  });

  it("lists loaded matches newest first, then older ones from storage", async () => {
    await expect(searchTale("  ALBATROSS ")).resolves.toEqual([
      { index: 42, entryId: "c" },
      { index: 40, entryId: "a" },
      { index: 30, entryId: "old-2" },
      { index: 12, entryId: "old-1" },
    ]);
    expect(searchLogText).toHaveBeenCalledExactlyOnceWith(
      "tale",
      "albatross",
      40,
      498,
    );
  });

  it("uses the loaded text, so unsaved edits are found", async () => {
    useTaleStore.setState({
      log: [entry("a", "Edited just now")],
      oldestLoadedIndex: 0,
    });
    await expect(searchTale("just now")).resolves.toEqual([
      { index: 0, entryId: "a" },
    ]);
    expect(searchLogText).not.toHaveBeenCalled();
  });

  it("stops at the limit without reading storage", async () => {
    await expect(searchTale("albatross", 1)).resolves.toEqual([
      { index: 42, entryId: "c" },
    ]);
    expect(searchLogText).not.toHaveBeenCalled();
    await expect(searchTale("   ")).resolves.toEqual([]);
  });

  it("loads the story above a match, then shows it with the phrase marked", async () => {
    vi.mocked(ensureIndexLoaded).mockResolvedValue(true);
    vi.mocked(revealPassage).mockReturnValue(true);

    await expect(
      goToLogEntry({ index: 41, entryId: "b" }, { highlight: "rain" }),
    ).resolves.toBe(true);

    expect(ensureIndexLoaded).toHaveBeenCalledExactlyOnceWith(29);
    expect(revealPassage).toHaveBeenCalledExactlyOnceWith("b", {
      behavior: "auto",
      highlight: "rain",
    });
  });

  it("shows the next passage on screen when the target has nothing to show", async () => {
    vi.mocked(ensureIndexLoaded).mockResolvedValue(true);
    vi.mocked(revealPassage).mockImplementation((id) => id === "c");

    await expect(
      goToLogEntry({ index: 41, entryId: "b" }, { highlight: "rain" }),
    ).resolves.toBe(true);

    expect(vi.mocked(revealPassage).mock.calls).toEqual([
      ["b", { behavior: "auto", highlight: "rain" }],
      ["c", { behavior: "auto", highlight: undefined }],
    ]);
  });

  it("shows nothing when cancelled while the story loads", async () => {
    const controller = new AbortController();
    vi.mocked(ensureIndexLoaded).mockImplementation(async () => {
      controller.abort();
      return true;
    });
    vi.mocked(revealPassage).mockReturnValue(true);

    await expect(
      goToLogEntry(
        { index: 41, entryId: "b" },
        { highlight: "rain", signal: controller.signal },
      ),
    ).resolves.toBe(false);
    expect(revealPassage).not.toHaveBeenCalled();
  });

  it("gives up when the story could not be loaded", async () => {
    vi.mocked(ensureIndexLoaded).mockResolvedValue(false);
    await expect(goToLogEntry({ index: 3, entryId: "x" })).resolves.toBe(false);
    expect(revealPassage).not.toHaveBeenCalled();
  });
});
