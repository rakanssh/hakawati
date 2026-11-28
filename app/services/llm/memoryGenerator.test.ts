import { beforeEach, describe, expect, it, vi } from "vitest";
import { LogEntryMode, LogEntryRole, type LogEntry } from "@/types/log.type";

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

const llmMocks = vi.hoisted(() => ({
  lowerRoleReasoningEffort: vi.fn(),
  resolveModelRole: vi.fn(),
  sendRoleChat: vi.fn(),
}));

vi.mock("@/services/llm", () => llmMocks);

const { useSettingsStore } = await import("@/store/useSettingsStore");
const {
  buildChapterSummaryMessages,
  buildFoldSummaryMessages,
  foldChaptersSummary,
  formatEntriesForSummary,
  generateChapterSummary,
  MAX_CHUNK_INPUT_TOKENS,
  memoryChunkInputBudget,
} = await import("./memoryGenerator");

const entry = (
  id: string,
  role: LogEntryRole,
  text: string,
  extra: Partial<LogEntry> = {},
): LogEntry => ({ id, role, mode: LogEntryMode.DO, text, ...extra });

describe("story memory generator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    llmMocks.resolveModelRole.mockReturnValue({
      role: "utility",
      config: {},
      model: { id: "helper-1", name: "Helper", contextLength: 64_000 },
    });
    useSettingsStore.setState({
      contextWindow: 1500,
      maxTokens: 500,
    });
  });

  it("joins GM chains and Story inputs cleanly, skips Continue prompts, and includes GM actions", () => {
    const formatted = formatEntriesForSummary([
      entry("p1", LogEntryRole.PLAYER, "I offer to help sort the books."),
      entry("g1", LogEntryRole.GM, "Nadia hands you a stack of novels. ", {
        chainId: "c1",
      }),
      entry("g1-story", LogEntryRole.GM, "You set them beside the window. ", {
        chainId: "c1",
        isStoryInput: true,
        mode: LogEntryMode.STORY,
      }),
      entry("g1-cont", LogEntryRole.GM, "Sunlight warms the counter.", {
        chainId: "c1",
        actions: [
          {
            type: "ADD_TO_INVENTORY",
            payload: { item: "Brass Bookmark" },
          },
          {
            type: "MODIFY_STAT",
            payload: { name: "Mood", value: 5 },
          },
        ],
      }),
      entry("p2", LogEntryRole.PLAYER, "", { mode: LogEntryMode.CONTINUE }),
    ]);

    expect(formatted).toContain(
      "[Player]\nAction: I offer to help sort the books.",
    );
    expect(formatted).toContain(
      "[Story]\nNadia hands you a stack of novels. You set them beside the window. Sunlight warms the counter.\n[Changes: Gained Brass Bookmark; Mood +5]",
    );
    expect(formatted).not.toContain("[Narrator");
    expect(formatted).not.toContain("Continue");
  });

  it("builds plain-prose chapter and fold requests without JSON instructions", () => {
    const messages = buildChapterSummaryMessages({
      plot: "Reopening a quiet neighborhood bookshop.",
      earlierSummaries: ["You arrived on Cedar Street on Monday."],
      entries: [
        entry("g1", LogEntryRole.GM, "Tariq dropped by with mint tea."),
      ],
      compact: true,
    });
    expect(messages[0].content).not.toContain("JSON");
    expect(messages[1].content).toContain(
      "Plot:\nReopening a quiet neighborhood bookshop.",
    );
    expect(messages[1].content).toContain(
      "Earlier in the story:\n\nYou arrived on Cedar Street on Monday.",
    );
    expect(messages[1].content).toContain(
      "Passages to summarize:\n\n[Story]\nTariq dropped by with mint tea.",
    );
    expect(messages[1].content).toContain("one brief paragraph");

    const foldMessages = buildFoldSummaryMessages({
      plot: "Bookshop.",
      summaries: ["Part one.", "Part two."],
    });
    expect(foldMessages[1].content).toContain(
      "Earlier summaries to condense:\n\nPart one.\n\nPart two.",
    );
  });

  it("uses model contextLength when reported and falls back to contextWindow for unknown local models", () => {
    expect(memoryChunkInputBudget()).toBe(MAX_CHUNK_INPUT_TOKENS);

    llmMocks.resolveModelRole.mockReturnValue({
      role: "utility",
      config: {},
      model: { id: "small-local", name: "Small", contextLength: 8192 },
    });
    expect(memoryChunkInputBudget()).toBe(8192 - 1500 - 2400);

    useSettingsStore.setState({ contextWindow: 8000 });
    llmMocks.resolveModelRole.mockReturnValue({
      role: "utility",
      config: {},
      model: { id: "unknown-local", name: "Unknown" },
    });
    expect(memoryChunkInputBudget()).toBe(8000 - 1500 - 2400);
  });

  it("cleans prose output and rejects empty replies", async () => {
    llmMocks.sendRoleChat.mockResolvedValue({
      content: "# Summary\n\nYou sorted boxes with Nadia and met Tariq.",
    });
    const summary = await generateChapterSummary({
      earlierSummaries: [],
      entries: [entry("g1", LogEntryRole.GM, "Boxes and tea.")],
    });
    expect(summary).toBe("You sorted boxes with Nadia and met Tariq.");
    expect(
      llmMocks.sendRoleChat.mock.calls[0][1].reasoningEffort,
    ).toBeUndefined();

    llmMocks.sendRoleChat.mockResolvedValue({ content: "   " });
    await expect(
      foldChaptersSummary({ summaries: ["One.", "Two."] }),
    ).rejects.toThrow("empty");
  });
});
