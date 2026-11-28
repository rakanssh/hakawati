import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@lingui/core";
import { LogEntryMode, LogEntryRole, type LogEntry } from "@/types/log.type";
import type { IndexedMemoryChapter } from "@/lib/story-memory";

i18n.load("en", {});
i18n.activate("en");

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string, ...values: unknown[]) =>
    typeof value === "string"
      ? value
      : value.reduce(
          (acc, part, index) => acc + part + (values[index] ?? ""),
          "",
        ),
}));

const mocks = vi.hoisted(() => ({
  generateChapterSummary: vi.fn(),
  foldChaptersSummary: vi.fn(),
  applyStoryMemoryWrites: vi.fn(),
  getLogEntries: vi.fn(),
  getStoryMemoryChapters: vi.fn(),
  wakeSyncBackground: vi.fn(),
  toastError: vi.fn(),
  historyBudget: 1000,
  chunkInputBudget: 12_000,
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));
vi.mock("@/repositories/tale.repository", () => ({
  applyStoryMemoryWrites: mocks.applyStoryMemoryWrites,
  getLogEntries: mocks.getLogEntries,
  getStoryMemoryChapters: mocks.getStoryMemoryChapters,
}));
vi.mock("@/services/open-tale-sync", () => ({ isTaleInPlay: () => true }));
vi.mock("@/services/sync-wakeup", () => ({
  wakeSyncBackground: mocks.wakeSyncBackground,
}));
vi.mock("@/services/llm/memoryContext", () => ({
  estimateHistoryBudget: () => mocks.historyBudget,
  storyMemoryEnabled: () => true,
}));
vi.mock("@/store/useSettingsStore", () => ({
  isModelRoleConfigured: () => true,
  useSettingsStore: { getState: () => ({ modelRoles: { utility: {} } }) },
}));
vi.mock("@/services/llm/memoryGenerator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/llm/memoryGenerator")>()),
  generateChapterSummary: mocks.generateChapterSummary,
  foldChaptersSummary: mocks.foldChaptersSummary,
  memoryChunkInputBudget: () => mocks.chunkInputBudget,
}));

const { countLogVerbatimTokens } = await import(
  "@/services/llm/contextAssembly"
);
const { useTaleStore } = await import("@/store/useTaleStore");
const { usePlayActivityStore } = await import("@/store/usePlayActivityStore");
const {
  cancelStoryMemory,
  findUnsummarizedEarlierGaps,
  hasUnsummarizedEarlierGap,
  isStoryMemoryBackfilling,
  MIN_VERBATIM_BLOCKS,
  planEarlierChunks,
  planMemoryCompaction,
  planMemoryFold,
  scheduleStoryMemory,
  shouldOfferCatchUpBanner,
  stopStoryMemoryJob,
  summarizeEarlier,
  useStoryMemoryStatusStore,
} = await import("./story-memory");

function turns(count: number, words = 45): LogEntry[] {
  return Array.from({ length: count }, (_, i): LogEntry[] => [
    {
      id: `p${i}`,
      role: LogEntryRole.PLAYER,
      mode: LogEntryMode.DO,
      text: `I take turn ${i}.`,
    },
    {
      id: `g${i}`,
      role: LogEntryRole.GM,
      mode: LogEntryMode.STORY,
      text: `Scene ${i}. ${"cedar ".repeat(words)}`,
      chainId: `c${i}`,
    },
  ]).flat();
}

describe("planning story memory", () => {
  it("stays quiet below 90% of available verbatim room", () => {
    const log = turns(10);
    const totalTokens = countLogVerbatimTokens(log);
    expect(
      planMemoryCompaction({
        log,
        oldestLoadedIndex: 0,
        chapters: [],
        historyBudget: Math.ceil(totalTokens / 0.85),
      }),
    ).toBeNull();
  });

  it("compacts a 40-50% stride once verbatim crosses 90% and keeps atomic blocks", () => {
    const log = turns(20);
    const totalTokens = countLogVerbatimTokens(log);
    const historyBudget = Math.floor(totalTokens * 0.95);
    const plan = planMemoryCompaction({
      log,
      oldestLoadedIndex: 0,
      chapters: [],
      historyBudget,
    });

    expect(plan).not.toBeNull();
    expect(plan!.fromId).toBe("p0");
    expect(plan!.endEntryId.startsWith("g")).toBe(true);
    const remaining = log.slice(plan!.endIndex + 1);
    expect(countLogVerbatimTokens(remaining)).toBeLessThanOrEqual(
      0.5 * historyBudget,
    );
  });

  it("compacts tales played entirely with Story input and Continue on one shared chain", () => {
    const chainLog: LogEntry[] = Array.from(
      { length: 10 },
      (_, i): LogEntry[] => [
        {
          id: `s${i}`,
          role: LogEntryRole.GM,
          mode: LogEntryMode.STORY,
          text: `You turn corner ${i}. `,
          chainId: "one-chain",
          isStoryInput: true,
        },
        {
          id: `g${i}`,
          role: LogEntryRole.GM,
          mode: LogEntryMode.STORY,
          text: `Continuation ${i}. ${"cedar ".repeat(45)}`,
          chainId: "one-chain",
        },
      ],
    ).flat();

    const plan = planMemoryCompaction({
      log: chainLog,
      oldestLoadedIndex: 0,
      chapters: [],
      historyBudget: 500,
    });

    expect(plan).not.toBeNull();
    expect(plan!.fromId).toBe("s0");
    expect(plan!.endEntryId.startsWith("g")).toBe(true);
    const keptGmCount = chainLog
      .slice(plan!.endIndex + 1)
      .filter((entry) => !entry.isStoryInput).length;
    expect(keptGmCount).toBeGreaterThanOrEqual(MIN_VERBATIM_BLOCKS);
  });

  it("caps a huge unsummarized old tale to one chunk behind verbatim", () => {
    const log = turns(40, 40);
    const plan = planMemoryCompaction({
      log,
      oldestLoadedIndex: 0,
      chapters: [],
      historyBudget: 1200,
      maxChunkTokens: 450,
    });

    expect(plan).not.toBeNull();
    expect(plan!.startIndex).toBeGreaterThan(0);
    expect(countLogVerbatimTokens(plan!.entries)).toBeLessThanOrEqual(450);
  });

  it("folds oldest chapters once memory exceeds 30% while keeping the newest two intact", () => {
    const longProse =
      "Nadia sorted damp boxes behind the poetry shelf. ".repeat(12);
    const chapters: IndexedMemoryChapter[] = Array.from(
      { length: 5 },
      (_, i) => ({
        endEntryId: `g${i}`,
        endIndex: i * 2 + 1,
        fromId: `p${i}`,
        startIndex: i * 2,
        text: `Part ${i}: ${longProse}`,
      }),
    );

    const fold = planMemoryFold(chapters, 1000);
    expect(fold).not.toBeNull();
    expect(fold!.chapters.length).toBeGreaterThanOrEqual(2);
    expect(fold!.chapters.length).toBeLessThanOrEqual(3);
    expect(fold!.target.endEntryId).toBe(
      fold!.chapters[fold!.chapters.length - 1].endEntryId,
    );
  });

  it("never folds across an unsummarized gap between chapters", () => {
    const longProse =
      "Nadia sorted damp boxes behind the poetry shelf. ".repeat(14);
    const chapters: IndexedMemoryChapter[] = [
      {
        endEntryId: "g0",
        endIndex: 1,
        fromId: "p0",
        startIndex: 0,
        text: `Part 0: ${longProse}`,
      },
      {
        endEntryId: "g1",
        endIndex: 3,
        fromId: "p1",
        startIndex: 2,
        text: `Part 1: ${longProse}`,
      },
      {
        endEntryId: "g10",
        endIndex: 21,
        fromId: "p10",
        startIndex: 20,
        text: `Part 2: ${longProse}`,
      },
      {
        endEntryId: "g11",
        endIndex: 23,
        fromId: "p11",
        startIndex: 22,
        text: `Part 3: ${longProse}`,
      },
      {
        endEntryId: "g12",
        endIndex: 25,
        fromId: "p12",
        startIndex: 24,
        text: `Part 4: ${longProse}`,
      },
    ];

    const fold = planMemoryFold(chapters, 1000);
    expect(fold).not.toBeNull();
    expect(fold!.chapters.map((chapter) => chapter.endEntryId)).toEqual([
      "g0",
      "g1",
    ]);
  });

  it("chunks earlier backlog cleanly and detects when to offer the catch-up banner", () => {
    const log = turns(12, 30);
    const chunks = planEarlierChunks(log, 0, 260);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].fromId).toBe("p0");
    expect(chunks.at(-1)!.endEntryId).toBe("g11");

    expect(
      shouldOfferCatchUpBanner({
        taleId: "t1",
        log,
        oldestLoadedIndex: 0,
        memoryChapters: [],
        storyMemory: true,
        helperConfigured: true,
        historyBudget: 400,
      }),
    ).toBe(true);
    expect(
      shouldOfferCatchUpBanner({
        taleId: "t1",
        log,
        oldestLoadedIndex: 0,
        memoryChapters: [
          {
            endEntryId: "g3",
            endIndex: 7,
            fromId: "p0",
            startIndex: 0,
            text: "Summary.",
          },
        ],
        storyMemory: true,
        helperConfigured: true,
        historyBudget: 400,
      }),
    ).toBe(false);
  });
});

describe("running story memory jobs", () => {
  beforeEach(() => {
    mocks.historyBudget = 800;
    mocks.chunkInputBudget = 12_000;
    useTaleStore.setState({
      id: "tale-1",
      log: turns(20, 40),
      memoryChapters: [],
      oldestLoadedIndex: 0,
      totalLogCount: 40,
    });
    mocks.applyStoryMemoryWrites.mockImplementation(
      async (_taleId: string, writes: { entryId: string }[]) =>
        writes.map((write) => write.entryId),
    );
    mocks.getStoryMemoryChapters.mockResolvedValue([]);
  });

  afterEach(() => {
    cancelStoryMemory();
    usePlayActivityStore.setState({ narrating: 0, assistantWriting: 0 });
    vi.clearAllMocks();
  });

  it("summarizes an overflowing stretch and saves the chapter to store", async () => {
    mocks.generateChapterSummary.mockResolvedValue(
      "You spent the morning sorting boxes with Nadia.",
    );

    scheduleStoryMemory("tale-1");

    await vi.waitFor(() => expect(mocks.wakeSyncBackground).toHaveBeenCalled());
    const chapters = useTaleStore.getState().memoryChapters;
    expect(chapters).toHaveLength(1);
    expect(chapters[0].fromId).toBe("p0");
    expect(chapters[0].text).toBe(
      "You spent the morning sorting boxes with Nadia.",
    );
  });

  it("prioritizes redoing a stale chapter over new compaction", async () => {
    const staleMemory = {
      fromId: "p0",
      text: "Old summary.",
      stale: true as const,
    };
    useTaleStore.setState((state) => ({
      log: state.log.map((entry) =>
        entry.id === "g3" ? { ...entry, memory: staleMemory } : entry,
      ),
      memoryChapters: [
        {
          endEntryId: "g3",
          endIndex: 7,
          fromId: "p0",
          startIndex: 0,
          text: "Old summary.",
          stale: true,
        },
      ],
    }));
    mocks.generateChapterSummary.mockResolvedValue("Updated summary.");

    scheduleStoryMemory("tale-1");

    await vi.waitFor(() =>
      expect(useTaleStore.getState().memoryChapters[0].text).toBe(
        "Updated summary.",
      ),
    );
    expect(useTaleStore.getState().memoryChapters[0].stale).toBeUndefined();
  });

  it("aborts cleanly when narration starts and preserves stale state", async () => {
    useTaleStore.setState({
      memoryChapters: [
        {
          endEntryId: "g3",
          endIndex: 7,
          fromId: "p0",
          startIndex: 0,
          text: "Old summary.",
          stale: true,
        },
      ],
    });
    let seen: AbortSignal | undefined;
    mocks.generateChapterSummary.mockImplementation(
      (_request: unknown, signal: AbortSignal) => {
        seen = signal;
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          ),
        );
      },
    );

    scheduleStoryMemory("tale-1");
    await vi.waitFor(() => expect(seen).toBeDefined());
    usePlayActivityStore.setState({ narrating: 1 });

    expect(seen?.aborted).toBe(true);
    await Promise.resolve();
    expect(mocks.applyStoryMemoryWrites).not.toHaveBeenCalled();
    expect(useTaleStore.getState().memoryChapters[0].stale).toBe(true);
  });

  it("aborts cleanly when assistant writing starts during backfill", async () => {
    const full = turns(14, 30);
    useTaleStore.setState({
      id: "tale-1",
      log: full.slice(12),
      memoryChapters: [],
      oldestLoadedIndex: 12,
      totalLogCount: full.length,
    });
    mocks.getLogEntries.mockImplementation(
      async (_id: string, start: number, limit: number) =>
        full.slice(start, start + limit),
    );
    let seen: AbortSignal | undefined;
    mocks.generateChapterSummary.mockImplementation(
      (_request: unknown, signal: AbortSignal) => {
        seen = signal;
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          ),
        );
      },
    );

    const pending = summarizeEarlier("tale-1");
    await vi.waitFor(() => expect(seen).toBeDefined());
    usePlayActivityStore.setState({ assistantWriting: 1 });

    expect(seen?.aborted).toBe(true);
    expect(await pending).toBe(false);
    expect(isStoryMemoryBackfilling("tale-1")).toBe(false);
  });

  it("backfills an old tale via summarizeEarlier from SQLite", async () => {
    const full = turns(14, 30);
    useTaleStore.setState({
      id: "tale-1",
      log: full.slice(12),
      memoryChapters: [],
      oldestLoadedIndex: 12,
      totalLogCount: full.length,
    });
    mocks.getLogEntries.mockImplementation(
      async (_id: string, start: number, limit: number) =>
        full.slice(start, start + limit),
    );
    mocks.generateChapterSummary.mockResolvedValue("Earlier stretch summary.");

    const ok = await summarizeEarlier("tale-1");
    expect(ok).toBe(true);
    expect(useTaleStore.getState().memoryChapters.length).toBeGreaterThan(0);
    expect(useTaleStore.getState().memoryChapters[0].fromId).toBe("p0");
  });

  it("resumes earlier backfill cleanly after stopping partway without leaving a gap", async () => {
    const full = turns(16, 30);
    mocks.chunkInputBudget = 240;
    useTaleStore.setState({
      id: "tale-1",
      log: full.slice(24),
      memoryChapters: [],
      oldestLoadedIndex: 24,
      totalLogCount: full.length,
    });
    mocks.getLogEntries.mockImplementation(
      async (_id: string, start: number, limit: number) =>
        full.slice(start, start + limit),
    );

    let call = 0;
    let sawBackfillingStatus = false;
    mocks.generateChapterSummary.mockImplementation(async () => {
      call += 1;
      if (isStoryMemoryBackfilling("tale-1")) sawBackfillingStatus = true;
      if (call === 2) {
        stopStoryMemoryJob();
        throw new DOMException("Aborted", "AbortError");
      }
      return `Chunk ${call} summary.`;
    });

    const firstPass = await summarizeEarlier("tale-1");
    expect(firstPass).toBe(true);
    expect(sawBackfillingStatus).toBe(true);
    expect(isStoryMemoryBackfilling("tale-1")).toBe(false);

    const afterStop = useTaleStore.getState().memoryChapters;
    expect(afterStop).toHaveLength(1);
    expect(afterStop[0].startIndex).toBe(0);
    expect(afterStop[0].endIndex).toBeLessThan(23);
    expect(hasUnsummarizedEarlierGap(afterStop, 24)).toBe(true);
    expect(
      shouldOfferCatchUpBanner({
        taleId: "tale-1",
        log: full.slice(24),
        oldestLoadedIndex: 24,
        memoryChapters: afterStop,
        storyMemory: true,
        helperConfigured: true,
        historyBudget: 800,
      }),
    ).toBe(true);

    mocks.generateChapterSummary.mockImplementation(async () => {
      call += 1;
      return `Resumed chunk ${call} summary.`;
    });
    const resumed = await summarizeEarlier("tale-1");
    expect(resumed).toBe(true);

    const finished = useTaleStore.getState().memoryChapters;
    expect(hasUnsummarizedEarlierGap(finished, 24)).toBe(false);
    expect(finished[0].endEntryId).toBe(afterStop[0].endEntryId);
    for (let i = 0; i < finished.length - 1; i += 1) {
      expect(finished[i].endIndex + 1).toBe(finished[i + 1].startIndex);
    }
  });

  it("fills a middle gap between chapters when summarizeEarlier runs", async () => {
    const full = turns(14, 25);
    const existing: IndexedMemoryChapter[] = [
      {
        endEntryId: full[5].id,
        endIndex: 5,
        fromId: full[0].id,
        startIndex: 0,
        text: "Opening summary.",
      },
      {
        endEntryId: full[21].id,
        endIndex: 21,
        fromId: full[18].id,
        startIndex: 18,
        text: "Later summary.",
      },
    ];
    useTaleStore.setState({
      id: "tale-1",
      log: full.slice(18),
      memoryChapters: existing,
      oldestLoadedIndex: 18,
      totalLogCount: full.length,
    });
    expect(findUnsummarizedEarlierGaps(existing, 18)).toEqual([
      { startIndex: 6, endExclusive: 18 },
    ]);
    mocks.getLogEntries.mockImplementation(
      async (_id: string, start: number, limit: number) =>
        full.slice(start, start + limit),
    );
    mocks.generateChapterSummary.mockResolvedValue("Middle gap summary.");

    const ok = await summarizeEarlier("tale-1");
    expect(ok).toBe(true);
    const chapters = useTaleStore.getState().memoryChapters;
    expect(chapters).toHaveLength(3);
    expect(chapters.map((c) => [c.startIndex, c.endIndex])).toEqual([
      [0, 5],
      [6, 17],
      [18, 21],
    ]);
    expect(hasUnsummarizedEarlierGap(chapters, 18)).toBe(false);
  });

  it("does not auto-redo a stale folded Earlier chapter in the background", async () => {
    mocks.historyBudget = 50_000;
    const staleFolded = {
      fromId: "p0",
      text: "Folded earlier story.",
      stale: true as const,
      folded: true as const,
    };
    useTaleStore.setState((state) => ({
      log: state.log.map((entry) =>
        entry.id === "g3" ? { ...entry, memory: staleFolded } : entry,
      ),
      memoryChapters: [
        {
          endEntryId: "g3",
          endIndex: 7,
          fromId: "p0",
          startIndex: 0,
          text: "Folded earlier story.",
          stale: true,
          folded: true,
        },
      ],
    }));

    scheduleStoryMemory("tale-1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.generateChapterSummary).not.toHaveBeenCalled();
    expect(useTaleStore.getState().memoryChapters[0].stale).toBe(true);
  });

  it("preserves stale on a folded chapter when an outdated Earlier chapter is folded again", async () => {
    const longProse =
      "Nadia sorted damp boxes behind the poetry shelf. ".repeat(14);
    const chapters: IndexedMemoryChapter[] = Array.from(
      { length: 5 },
      (_, i) => ({
        endEntryId: `g${i}`,
        endIndex: i * 2 + 1,
        fromId: `p${i}`,
        startIndex: i * 2,
        text: `Part ${i}: ${longProse}`,
        ...(i === 0 ? { folded: true, stale: true } : {}),
      }),
    );
    mocks.historyBudget = 1000;
    useTaleStore.setState({
      id: "tale-1",
      log: turns(6, 5).map((entry) => {
        const ch = chapters.find((item) => item.endEntryId === entry.id);
        return ch
          ? {
              ...entry,
              memory: {
                fromId: ch.fromId,
                text: ch.text,
                ...(ch.folded ? { folded: true } : {}),
                ...(ch.stale ? { stale: true } : {}),
              },
            }
          : entry;
      }),
      memoryChapters: chapters,
      oldestLoadedIndex: 0,
      totalLogCount: 12,
    });
    mocks.foldChaptersSummary.mockResolvedValue("Refolded summary.");

    scheduleStoryMemory("tale-1");

    await vi.waitFor(() =>
      expect(mocks.foldChaptersSummary).toHaveBeenCalledTimes(1),
    );
    await vi.waitFor(() =>
      expect(useTaleStore.getState().memoryChapters[0].text).toBe(
        "Refolded summary.",
      ),
    );
    expect(useTaleStore.getState().memoryChapters[0].folded).toBe(true);
    expect(useTaleStore.getState().memoryChapters[0].stale).toBe(true);
  });

  it("persists catch-up banner dismissal in localStorage", () => {
    useStoryMemoryStatusStore.getState().dismissBanner("old-tale-42");
    expect(
      useStoryMemoryStatusStore.getState().dismissedBannerTaleIds[
        "old-tale-42"
      ],
    ).toBe(true);
    expect(
      JSON.parse(
        globalThis.localStorage.getItem(
          "hakawati:story-memory-banner-dismissed",
        ) ?? "[]",
      ),
    ).toContain("old-tale-42");
  });

  it("pauses background runs for the session after 3 failures and toasts once", async () => {
    mocks.generateChapterSummary.mockRejectedValue(new Error("Helper down"));

    for (let run = 1; run <= 3; run += 1) {
      scheduleStoryMemory("tale-1");
      await vi.waitFor(() =>
        expect(mocks.generateChapterSummary).toHaveBeenCalledTimes(run),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError.mock.calls[0][0]).toContain("Helper down");

    scheduleStoryMemory("tale-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.generateChapterSummary).toHaveBeenCalledTimes(3);
  });
});
