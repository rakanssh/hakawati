import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

import { buildMessage } from "./promptBuilder";
import {
  buildContextFractionSlices,
  useContextUsageStore,
} from "./contextUsage";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";
import {
  GameMode,
  LogEntryMode,
  LogEntryRole,
  PromptComponentType,
  StorybookCategory,
  type LogEntry,
  type StoryCard,
} from "@/types";

function makeLog(turnCount: number, words = 20): LogEntry[] {
  return Array.from({ length: turnCount }, (_, i): LogEntry[] => [
    {
      id: `p${i}`,
      role: LogEntryRole.PLAYER,
      mode: LogEntryMode.DO,
      text: `I explore room ${i}.`,
    },
    {
      id: `g${i}`,
      role: LogEntryRole.GM,
      mode: LogEntryMode.STORY,
      text: `Room ${i} smells of cedar. ${"lantern ".repeat(words)}`,
      chainId: `c${i}`,
    },
  ]).flat();
}

describe("narrator context usage snapshot", () => {
  const initialSettings = useSettingsStore.getState();

  beforeEach(() => {
    useContextUsageStore.getState().clearSnapshot();
    useSettingsStore.setState({
      contextWindow: 4096,
      maxTokens: 1024,
      storyMemory: true,
    });
  });

  afterEach(() => {
    useContextUsageStore.getState().clearSnapshot();
    useSettingsStore.setState({
      contextWindow: initialSettings.contextWindow,
      maxTokens: initialSettings.maxTokens,
      storyMemory: initialSettings.storyMemory,
    });
  });

  it("records exact additive section tokens, cards, memory chapters, and raw messages", async () => {
    const log = makeLog(16, 40);
    const chapters = [
      {
        endEntryId: "g5",
        endIndex: 11,
        fromId: "p0",
        startIndex: 0,
        text: "You searched the lower rooms and found a brass key.",
      },
    ];
    useTaleStore.setState({
      id: "tale-usage-1",
      log,
      memoryChapters: chapters,
      oldestLoadedIndex: 0,
      totalLogCount: log.length,
    });

    const cards: StoryCard[] = [
      {
        id: "card-pinned",
        title: "The Old Library",
        triggers: ["library"],
        content: "A silent archive carved into basalt.",
        category: StorybookCategory.PLACE,
        isPinned: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "card-triggered",
        title: "Cedar Lantern",
        triggers: ["lantern"],
        content: "Burns with a cool blue flame.",
        category: StorybookCategory.THING,
        isPinned: false,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "card-unused",
        title: "Harbor Docks",
        triggers: ["shipyard"],
        content: "Mist-covered wooden piers.",
        category: StorybookCategory.PLACE,
        isPinned: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];

    useSettingsStore.setState({
      contextWindow: 1600,
      maxTokens: 400,
      storyMemory: true,
    });

    const req = await buildMessage({
      log,
      stats: [{ name: "HP", value: 90, range: [0, 100] }],
      inventory: [{ id: "i1", name: "Brass Key" }],
      lastMessage: { text: "I light the lantern.", mode: LogEntryMode.DO },
      components: [
        {
          id: "c-plot",
          type: PromptComponentType.PLOT,
          content: "Find the missing astrolabe before dawn.",
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: "c-note",
          type: PromptComponentType.AUTHOR_NOTE,
          content: "Keep sentences crisp and atmospheric.",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      storyCards: cards,
      model: { id: "test-model", name: "Test Narrator", contextLength: 8192 },
      gameMode: GameMode.GM,
    });

    const snapshot = useContextUsageStore.getState().snapshot;
    expect(snapshot).not.toBeNull();
    expect(snapshot!.taleId).toBe("tale-usage-1");
    expect(snapshot!.modelName).toBe("Test Narrator");
    expect(snapshot!.contextLimit).toBe(1600);
    expect(snapshot!.maxTokens).toBe(400);
    expect(snapshot!.promptBudget).toBe(1200);
    expect(snapshot!.messages).toEqual(req.messages);

    const sectionSum =
      snapshot!.sections.instructionsTokens +
      snapshot!.sections.plotTokens +
      snapshot!.sections.storyCardsTokens +
      snapshot!.sections.memoryTokens +
      snapshot!.sections.historyTokens +
      snapshot!.sections.currentTurnTokens;
    expect(sectionSum).toBe(snapshot!.usedTokens);

    expect(snapshot!.sections.gmPromptTokens).toBeGreaterThan(0);
    expect(snapshot!.sections.authorNoteTokens).toBeGreaterThan(0);
    expect(snapshot!.sections.plotTokens).toBeGreaterThan(0);
    expect(snapshot!.sections.gameStateTokens).toBeGreaterThan(0);
    expect(snapshot!.includedCards.map((c) => c.id)).toEqual([
      "card-pinned",
      "card-triggered",
    ]);
    expect(snapshot!.includedCards[0].isPinned).toBe(true);
    expect(snapshot!.includedCards[1].isPinned).toBe(false);
    expect(snapshot!.includedChapters).toHaveLength(1);
    expect(snapshot!.includedChapters[0].partNumber).toBe(1);

    const slices = buildContextFractionSlices(snapshot!);
    expect(slices.map((s) => s.key)).toEqual([
      "instructions",
      "plot",
      "storyCards",
      "memory",
      "history",
      "currentTurn",
    ]);
  });

  it("tracks chapters expanded back to full text when the window fits everything", async () => {
    const log = makeLog(4, 10);
    useTaleStore.setState({
      id: "tale-usage-2",
      log,
      memoryChapters: [
        {
          endEntryId: "g1",
          endIndex: 3,
          fromId: "p0",
          startIndex: 0,
          text: "Opening summary.",
        },
      ],
      oldestLoadedIndex: 0,
      totalLogCount: log.length,
    });

    await buildMessage({
      log,
      stats: [],
      inventory: [],
      lastMessage: { text: "I keep walking.", mode: LogEntryMode.DO },
      components: [],
      storyCards: [],
      model: { id: "big-model", name: "Big Model", contextLength: 32_000 },
      gameMode: GameMode.STORY_TELLER,
    });

    const snapshot = useContextUsageStore.getState().snapshot;
    expect(snapshot).not.toBeNull();
    expect(snapshot!.sections.memoryTokens).toBe(0);
    expect(snapshot!.includedChapters).toHaveLength(0);
    expect(snapshot!.totalChapterCount).toBe(1);
    expect(snapshot!.expandedChapterCount).toBe(1);
    expect(snapshot!.sections.gameStateTokens).toBe(0);
  });
});
