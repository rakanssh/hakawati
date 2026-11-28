import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useContextUsageStore } from "@/services/llm/contextUsage";
import { useTaleStore } from "@/store/useTaleStore";
import { GameMode } from "@/types";
import { ContextUsageMeter } from "./context-usage-meter";

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (value: TemplateStringsArray | string, ...values: unknown[]) =>
      typeof value === "string"
        ? value
        : value.reduce(
            (acc, part, index) => acc + part + (values[index] ?? ""),
            "",
          ),
    i18n: { locale: "en" },
  }),
}));

describe("ContextUsageMeter", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    useTaleStore.setState({ id: "tale-meter" });
    useContextUsageStore.getState().clearSnapshot();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useContextUsageStore.getState().clearSnapshot();
  });

  it("renders a grayed-out ring before a turn is sent and shows the empty note on click", () => {
    act(() => {
      root.render(<ContextUsageMeter />);
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[data-context-meter=""]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger!.hasAttribute("data-empty")).toBe(true);
    expect(trigger!.querySelectorAll("circle")).toHaveLength(1);

    act(() => trigger!.click());
    expect(document.body.textContent).toContain(
      "Send a turn to see how your context window is used.",
    );
  });

  it("renders colored fractions, expands story cards, and opens the raw prompt dialog", () => {
    useContextUsageStore.getState().recordSnapshot({
      taleId: "tale-meter",
      sentAt: Date.now(),
      modelId: "model-x",
      modelName: "Model X",
      gameMode: GameMode.STORY_TELLER,
      contextLimit: 10_000,
      contextWindow: 10_000,
      maxTokens: 2_000,
      promptBudget: 8_000,
      usedTokens: 4_000,
      sections: {
        instructionsTokens: 400,
        aiInstructionsTokens: 300,
        gmPromptTokens: 0,
        authorNoteTokens: 100,
        continueNoteTokens: 0,
        plotTokens: 500,
        storyCardsTokens: 600,
        memoryTokens: 700,
        historyTokens: 1_600,
        currentTurnTokens: 200,
        gameStateTokens: 0,
      },
      includedCards: [
        { id: "c1", title: "Lantern Guild", isPinned: false, tokens: 580 },
      ],
      includedChapters: [
        {
          endEntryId: "g5",
          partNumber: 1,
          folded: false,
          stale: false,
          tokens: 680,
        },
      ],
      totalChapterCount: 1,
      expandedChapterCount: 0,
      droppedChapterCount: 0,
      verbatimMessageCount: 10,
      trimmedHistory: false,
      storyMemoryEnabled: true,
      messages: [
        { role: "system", content: "You are a storyteller." },
        { role: "user", content: "Action: Open the gate." },
      ],
    });

    act(() => {
      root.render(<ContextUsageMeter />);
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[data-context-meter=""]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger!.hasAttribute("data-empty")).toBe(false);
    expect(trigger!.querySelectorAll("circle").length).toBeGreaterThan(2);

    act(() => trigger!.click());
    expect(document.body.textContent).toContain("50%");
    expect(document.body.textContent).toContain("Model X");

    const cardsButton = Array.from(document.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Story cards"),
    );
    expect(cardsButton).toBeDefined();
    act(() => cardsButton!.click());
    expect(document.body.textContent).toContain("Lantern Guild");
    expect(document.body.textContent).toContain("Triggered");

    const viewRaw = Array.from(document.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("View raw prompt"),
    );
    expect(viewRaw).toBeDefined();
    act(() => viewRaw!.click());

    expect(document.body.textContent).toContain("Last prompt sent");
    expect(document.body.textContent).toContain("You are a storyteller.");
    expect(document.body.textContent).toContain("Action: Open the gate.");
  });

  it("keeps a visible colored sliver on huge windows and clamps extreme percentages", () => {
    useContextUsageStore.getState().recordSnapshot({
      taleId: "tale-meter",
      sentAt: Date.now(),
      modelId: "huge-model",
      modelName: "Huge Model",
      gameMode: GameMode.STORY_TELLER,
      contextLimit: 200_000,
      contextWindow: 200_000,
      maxTokens: 4_000,
      promptBudget: 1,
      usedTokens: 400,
      sections: {
        instructionsTokens: 200,
        aiInstructionsTokens: 200,
        gmPromptTokens: 0,
        authorNoteTokens: 0,
        continueNoteTokens: 0,
        plotTokens: 0,
        storyCardsTokens: 0,
        memoryTokens: 100,
        historyTokens: 0,
        currentTurnTokens: 100,
        gameStateTokens: 0,
      },
      includedCards: [],
      includedChapters: [
        {
          endEntryId: "g1",
          partNumber: 1,
          folded: false,
          stale: true,
          tokens: 100,
        },
      ],
      totalChapterCount: 1,
      expandedChapterCount: 0,
      droppedChapterCount: 0,
      verbatimMessageCount: 0,
      trimmedHistory: false,
      storyMemoryEnabled: true,
      messages: [{ role: "user", content: "Hello" }],
    });

    act(() => {
      root.render(<ContextUsageMeter />);
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[data-context-meter=""]',
    );
    expect(trigger?.getAttribute("aria-label")).toContain(">999%");
    const coloredLengths = Array.from(trigger!.querySelectorAll("circle"))
      .slice(1)
      .filter(
        (circle) => circle.getAttribute("stroke") !== "var(--muted-foreground)",
      )
      .map((circle) =>
        Number.parseFloat(
          (circle.getAttribute("stroke-dasharray") ?? "0").split(" ")[0],
        ),
      );
    expect(coloredLengths.reduce((sum, len) => sum + len, 0)).toBeGreaterThan(
      3.5,
    );

    act(() => trigger!.click());
    expect(document.body.textContent).toContain(">999%");

    const compactionButton = Array.from(
      document.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.includes("Story compaction"));
    expect(compactionButton).toBeDefined();
    act(() => compactionButton!.click());
    expect(document.body.textContent).toContain("Outdated");
  });
});
