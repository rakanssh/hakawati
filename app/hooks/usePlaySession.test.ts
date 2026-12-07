import { i18n } from "@lingui/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiPreset, ApiType } from "@/types/api.type";
import { LogEntryMode, LogEntryRole, type LogEntry } from "@/types/log.type";
import { useComposerDraftStore } from "@/store/useComposerDraftStore";
import { useTaleStore } from "@/store/useTaleStore";
import { useSettingsStore } from "@/store/useSettingsStore";

i18n.load("en", {});
i18n.activate("en");

const llmMocks = vi.hoisted(() => ({
  send: vi.fn(),
  cancel: vi.fn(),
}));

const persistenceMocks = vi.hoisted(() => ({
  save: vi.fn(),
  saveTurn: vi.fn(),
  completePendingTurn: vi.fn(),
  retryTurn: vi.fn(),
  undoToEntryCount: vi.fn(),
  editEntry: vi.fn(),
  retryEntry: vi.fn(),
  redoEntry: vi.fn(),
}));

vi.mock("@/hooks/useLLM", () => ({
  useLLM: () => ({
    send: llmMocks.send,
    loading: false,
    cancel: llmMocks.cancel,
  }),
}));

vi.mock("@/hooks/useGameSaves", () => ({
  usePersistTale: () => ({
    ...persistenceMocks,
    saving: false,
    error: null,
    lastSaveSuccess: false,
  }),
}));

vi.mock("@/repositories/tale.repository", () => ({ getLogEntries: vi.fn() }));
vi.mock("@/prompts", () => ({ getActiveStorytellerPrompt: () => "" }));

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

import { usePlaySession } from "./usePlaySession";

function renderSessionHarness() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let controls: ReturnType<typeof usePlaySession> | undefined;

  function Harness() {
    controls = usePlaySession();
    return null;
  }

  const root = createRoot(container);
  act(() => {
    root.render(createElement(Harness));
  });

  return {
    get controls() {
      if (!controls) throw new Error("Harness did not render.");
      return controls;
    },
    cleanup() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("usePlaySession", () => {
  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    useComposerDraftStore.getState().resetDrafts();
    useTaleStore.setState({
      ...useTaleStore.getInitialState(),
      id: "tale-1",
      name: "Tale",
      isLoadingOlderEntries: false,
    });
    useSettingsStore.setState({
      ...useSettingsStore.getInitialState(),
      modelRoles: {
        ...useSettingsStore.getInitialState().modelRoles,
        narrator: {
          ...useSettingsStore.getInitialState().modelRoles.narrator,
          apiType: ApiType.OPENAI,
          activePreset: ApiPreset.GENERIC,
          baseUrl: "https://example.test/v1",
          apiKey: "",
          model: { id: "narrator-model", name: "Narrator" },
        },
      },
    });
  });

  async function flushAsyncWork() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("retains before/after action state across multiple batches for exact undo", async () => {
    const key = { id: "key-1", name: "Key", description: "Opens the vault" };
    useTaleStore.setState({
      stats: [{ name: "HP", value: 95, range: [0, 100] }],
      inventory: [key],
    });
    llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
      callbacks.onActionsReady([
        { type: "MODIFY_STAT", payload: { name: "HP", value: 10 } },
      ]);
      callbacks.onActionsReady([
        { type: "REMOVE_FROM_INVENTORY", payload: { item: "Key" } },
      ]);
      callbacks.onStoryStream("You heal and unlock the vault.");
      return { status: "completed" };
    });
    const harness = renderSessionHarness();
    try {
      const entry = await act(async () =>
        harness.controls.executeLlmSend("Unlock the vault", LogEntryMode.DO),
      );
      expect(entry?.actions).toHaveLength(2);
      expect(entry?.actionState).toEqual({
        before: {
          stats: [{ name: "HP", value: 95, range: [0, 100] }],
          inventory: [key],
        },
        after: {
          stats: [{ name: "HP", value: 100, range: [0, 100] }],
          inventory: [],
        },
      });
    } finally {
      harness.cleanup();
    }
  });

  it("ignores late narration and GM actions after a different tale is loaded", async () => {
    let complete!: () => void;
    llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
      await new Promise<void>((resolve) => {
        complete = resolve;
      });
      callbacks.onActionsReady([
        { type: "MODIFY_STAT", payload: { name: "HP", value: -40 } },
      ]);
      callbacks.onStoryStream("The previous tale's response.");
      return { status: "completed" };
    });
    const harness = renderSessionHarness();
    let pending!: Promise<LogEntry | null>;
    act(() => {
      pending = harness.controls.executeLlmSend(
        "Open the door",
        LogEntryMode.DO,
      );
    });
    useTaleStore.setState({
      ...useTaleStore.getInitialState(),
      id: "tale-2",
      stats: [{ name: "HP", value: 100, range: [0, 100] }],
    });
    await act(async () => {
      complete();
      await pending;
    });
    expect(useTaleStore.getState().log).toEqual([]);
    expect(useTaleStore.getState().stats[0].value).toBe(100);
    expect(persistenceMocks.saveTurn).not.toHaveBeenCalled();
    expect(await pending).toBeNull();
    harness.cleanup();
  });

  it("cancels and ignores a generation that finishes after the play page unmounts", async () => {
    let complete!: () => void;
    llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
      await new Promise<void>((resolve) => {
        complete = resolve;
      });
      callbacks.onStoryStream("A late response.");
      return { status: "completed" };
    });
    const harness = renderSessionHarness();
    let pending!: Promise<LogEntry | null>;
    act(() => {
      pending = harness.controls.executeLlmSend(
        "Open the door",
        LogEntryMode.DO,
      );
    });
    harness.cleanup();
    expect(llmMocks.cancel).toHaveBeenCalledTimes(1);
    await act(async () => {
      complete();
      await pending;
    });
    expect(persistenceMocks.saveTurn).not.toHaveBeenCalled();
    expect(await pending).toBeNull();
    // Nothing unsaved is left in the loaded tale.
    expect(useTaleStore.getState().log).toEqual([]);
  });

  it("removes the placeholder GM entry and skips persistence when generation aborts", async () => {
    llmMocks.send.mockResolvedValueOnce({
      status: "aborted",
      error: new DOMException("Aborted", "AbortError"),
    });
    const harness = renderSessionHarness();

    const result = await act(async () =>
      harness.controls.executeLlmSend("Open the door", LogEntryMode.DO),
    );

    expect(result).toBeNull();
    expect(useTaleStore.getState().log).toEqual([]);
    expect(useTaleStore.getState().totalLogCount).toBe(0);
    expect(persistenceMocks.saveTurn).not.toHaveBeenCalled();
    expect(persistenceMocks.completePendingTurn).not.toHaveBeenCalled();
    expect(persistenceMocks.undoToEntryCount).not.toHaveBeenCalled();
    expect(persistenceMocks.retryTurn).not.toHaveBeenCalled();
    expect(persistenceMocks.retryEntry).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("persists a normal submit as a completed partial turn when generation aborts after text", async () => {
    persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
    persistenceMocks.completePendingTurn.mockResolvedValueOnce(undefined);
    llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
      callbacks.onStoryStream("The hinges scream.");
      return {
        status: "aborted",
        error: new DOMException("Aborted", "AbortError"),
      };
    });
    const harness = renderSessionHarness();

    act(() => {
      harness.controls.setInput("Open the door");
    });
    await act(async () => {
      await harness.controls.handleSubmit();
    });
    await flushAsyncWork();

    const pendingEntries = persistenceMocks.saveTurn.mock.calls[0][1];
    const finalizedEntries =
      persistenceMocks.completePendingTurn.mock.calls[0][2];

    expect(persistenceMocks.saveTurn).toHaveBeenCalledWith(
      "tale-1",
      expect.any(Array),
    );
    expect(persistenceMocks.completePendingTurn).toHaveBeenCalledWith(
      "tale-1",
      pendingEntries,
      expect.any(Array),
      expect.any(Number),
      false,
    );
    expect(finalizedEntries.map((entry: LogEntry) => entry.role)).toEqual([
      "player",
      "gm",
    ]);
    expect(finalizedEntries[1].text).toBe("The hinges scream.");
    expect(persistenceMocks.undoToEntryCount).not.toHaveBeenCalled();
    expect(useTaleStore.getState().log.map((entry) => entry.text)).toEqual([
      "Open the door",
      "The hinges scream.",
    ]);

    harness.cleanup();
  });

  it("cancels a normal submit when generation aborts before text", async () => {
    persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
    persistenceMocks.undoToEntryCount.mockResolvedValueOnce(undefined);
    llmMocks.send.mockResolvedValueOnce({
      status: "aborted",
      error: new DOMException("Aborted", "AbortError"),
    });
    const harness = renderSessionHarness();

    act(() => {
      harness.controls.setInput("Open the door");
    });
    await act(async () => {
      await harness.controls.handleSubmit();
    });
    await flushAsyncWork();

    expect(persistenceMocks.saveTurn).toHaveBeenCalledWith(
      "tale-1",
      expect.any(Array),
    );
    expect(persistenceMocks.undoToEntryCount).toHaveBeenCalledWith("tale-1", 0);
    expect(persistenceMocks.completePendingTurn).not.toHaveBeenCalled();
    expect(useTaleStore.getState().log).toEqual([]);
    expect(useTaleStore.getState().totalLogCount).toBe(0);

    harness.cleanup();
  });

  it("undoes the turn instead of replying when Play closes while the entry saves", async () => {
    let finishSave!: () => void;
    persistenceMocks.saveTurn.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
    );
    persistenceMocks.undoToEntryCount.mockResolvedValueOnce(undefined);
    const harness = renderSessionHarness();
    act(() => {
      harness.controls.setInput("Open the door");
    });
    let submitting!: Promise<void>;
    act(() => {
      submitting = harness.controls.handleSubmit();
    });
    harness.cleanup();
    await act(async () => {
      finishSave();
      await submitting;
    });
    await flushAsyncWork();

    expect(llmMocks.send).not.toHaveBeenCalled();
    expect(persistenceMocks.undoToEntryCount).toHaveBeenCalledWith("tale-1", 0);
    expect(useTaleStore.getState().log).toEqual([]);
  });

  it("does not continue when saving the edit before it fails", async () => {
    const opening: LogEntry = {
      id: "gm-existing",
      role: LogEntryRole.GM,
      text: "The hall waits.",
    };
    useTaleStore.setState({ log: [opening], totalLogCount: 1 });
    persistenceMocks.editEntry.mockRejectedValueOnce(new Error("Disk full"));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const harness = renderSessionHarness();

    act(() => {
      harness.controls.handleContinue();
    });
    await flushAsyncWork();
    consoleError.mockRestore();

    expect(llmMocks.send).not.toHaveBeenCalled();
    harness.cleanup();
  });

  it("saves a partial continuation when continue generation aborts after text", async () => {
    useTaleStore.setState({
      ...useTaleStore.getInitialState(),
      id: "tale-1",
      log: [
        {
          id: "gm-existing",
          role: LogEntryRole.GM,
          text: "The hall waits.",
        },
      ],
      totalLogCount: 1,
    });
    persistenceMocks.editEntry.mockResolvedValueOnce(undefined);
    persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
    llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
      callbacks.onStoryStream(" A torch flickers.");
      return {
        status: "aborted",
        error: new DOMException("Aborted", "AbortError"),
      };
    });
    const harness = renderSessionHarness();

    act(() => {
      harness.controls.handleContinue();
    });
    await flushAsyncWork();

    expect(persistenceMocks.saveTurn).toHaveBeenCalledWith(
      "tale-1",
      expect.any(Array),
    );
    const savedEntries = persistenceMocks.saveTurn.mock.calls[0][1];
    expect(savedEntries).toHaveLength(1);
    expect(savedEntries[0].text).toBe(" A torch flickers.");
    expect(useTaleStore.getState().log.map((entry) => entry.text)).toEqual([
      "The hall waits. ",
      " A torch flickers.",
    ]);

    harness.cleanup();
  });

  it("replaces the retried turn when retry aborts after text", async () => {
    const playerEntry: LogEntry = {
      id: "player-1",
      role: LogEntryRole.PLAYER,
      mode: LogEntryMode.DO,
      text: "Open the door",
    };
    const oldGmEntry: LogEntry = {
      id: "gm-old",
      role: LogEntryRole.GM,
      text: "It stays shut.",
    };
    useTaleStore.setState({
      ...useTaleStore.getInitialState(),
      id: "tale-1",
      log: [playerEntry, oldGmEntry],
      totalLogCount: 2,
    });
    persistenceMocks.retryTurn.mockResolvedValueOnce(undefined);
    llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
      callbacks.onStoryStream("It opens halfway.");
      return {
        status: "aborted",
        error: new DOMException("Aborted", "AbortError"),
      };
    });
    const harness = renderSessionHarness();

    act(() => {
      harness.controls.handleRetry();
    });
    await flushAsyncWork();

    expect(persistenceMocks.retryTurn).toHaveBeenCalledWith(
      "tale-1",
      [playerEntry, oldGmEntry],
      expect.any(Array),
    );
    const replacementEntries = persistenceMocks.retryTurn.mock.calls[0][2];
    expect(replacementEntries.map((entry: LogEntry) => entry.text)).toEqual([
      "Open the door",
      "It opens halfway.",
    ]);
    expect(useTaleStore.getState().log.map((entry) => entry.text)).toEqual([
      "Open the door",
      "It opens halfway.",
    ]);

    harness.cleanup();
  });

  it("keeps why a reply failed as text, without placeholder narration", async () => {
    persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
    llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
      const error = new Error("No auth credentials found");
      callbacks.onError(error);
      return { status: "error", error };
    });
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const harness = renderSessionHarness();

    const entry = await act(async () =>
      harness.controls.executeLlmSend("Open the door", LogEntryMode.DO),
    );
    consoleError.mockRestore();

    expect(entry).toMatchObject({
      text: "",
      error: "No auth credentials found",
    });
    const [saved] = persistenceMocks.saveTurn.mock.calls[0][1];
    expect(JSON.parse(JSON.stringify(saved)).error).toBe(
      "No auth credentials found",
    );
    harness.cleanup();
  });

  it("keeps a Story passage when Retry runs after its reply was undone", async () => {
    const opening: LogEntry = {
      id: "gm-1",
      role: LogEntryRole.GM,
      text: "The hall waits.",
      chainId: "gm-1",
    };
    useTaleStore.setState({ log: [opening], totalLogCount: 1 });
    persistenceMocks.saveTurn.mockResolvedValue(undefined);
    persistenceMocks.completePendingTurn.mockResolvedValue(undefined);
    persistenceMocks.undoToEntryCount.mockResolvedValue(undefined);
    llmMocks.send
      .mockImplementationOnce(async (_message, callbacks) => {
        callbacks.onStoryStream("Shadows lengthen.");
        return { status: "completed" };
      })
      .mockImplementationOnce(async (_message, callbacks) => {
        callbacks.onStoryStream("Wind howls.");
        return { status: "completed" };
      });
    const harness = renderSessionHarness();

    act(() => {
      harness.controls.setAction({
        type: LogEntryMode.STORY,
        isRolling: false,
      });
      harness.controls.setInput("The lantern gutters.");
    });
    await act(async () => {
      await harness.controls.handleSubmit();
    });
    await flushAsyncWork();
    act(() => harness.controls.handleUndo());
    act(() => harness.controls.handleRetry());
    await flushAsyncWork();

    const passage = useTaleStore.getState().log[1];
    expect(passage).toMatchObject({
      text: "\n\nThe lantern gutters. ",
      isStoryInput: true,
    });
    expect(useTaleStore.getState().log.map((entry) => entry.text)).toEqual([
      "The hall waits.",
      "\n\nThe lantern gutters. ",
      "Wind howls.",
    ]);
    expect(persistenceMocks.retryEntry).not.toHaveBeenCalled();
    expect(persistenceMocks.retryTurn).not.toHaveBeenCalled();
    expect(persistenceMocks.saveTurn).toHaveBeenLastCalledWith("tale-1", [
      expect.objectContaining({ text: "Wind howls.", chainId: "gm-1" }),
    ]);
    harness.cleanup();
  });

  it.each([
    [
      "an unmarked passage from an earlier version",
      { id: "gm-1", role: LogEntryRole.GM, text: "The hall waits." },
      "gm-1",
    ],
    [
      "a passage that follows a player turn",
      {
        id: "player-1",
        role: LogEntryRole.PLAYER,
        mode: LogEntryMode.DO,
        text: "Listen",
      },
      undefined,
    ],
  ] as const)(
    "continues after %s instead of replacing it",
    async (_case, previous, chainId) => {
      const passage: LogEntry = {
        id: "passage",
        role: LogEntryRole.GM,
        mode: LogEntryMode.STORY,
        text: "\n\nThe lantern gutters. ",
        chainId,
      };
      useTaleStore.setState({
        log: [{ ...previous }, passage],
        totalLogCount: 2,
      });
      persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
      llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
        callbacks.onStoryStream("Wind howls.");
        return { status: "completed" };
      });
      const harness = renderSessionHarness();

      act(() => harness.controls.handleRetry());
      await flushAsyncWork();

      expect(llmMocks.send).toHaveBeenCalledWith(
        { text: passage.text, mode: LogEntryMode.CONTINUE },
        expect.any(Object),
      );
      expect(useTaleStore.getState().log.map((entry) => entry.text)).toEqual([
        previous.text,
        passage.text,
        "Wind howls.",
      ]);
      expect(persistenceMocks.retryEntry).not.toHaveBeenCalled();
      expect(persistenceMocks.retryTurn).not.toHaveBeenCalled();
      harness.cleanup();
    },
  );

  it("restores the retried entry when retry aborts before text", async () => {
    const playerEntry: LogEntry = {
      id: "player-1",
      role: LogEntryRole.PLAYER,
      mode: LogEntryMode.DO,
      text: "Open the door",
    };
    const oldGmEntry: LogEntry = {
      id: "gm-old",
      role: LogEntryRole.GM,
      text: "It stays shut.",
    };
    useTaleStore.setState({
      ...useTaleStore.getInitialState(),
      id: "tale-1",
      log: [playerEntry, oldGmEntry],
      totalLogCount: 2,
    });
    llmMocks.send.mockResolvedValueOnce({
      status: "aborted",
      error: new DOMException("Aborted", "AbortError"),
    });
    const harness = renderSessionHarness();

    act(() => {
      harness.controls.handleRetry();
    });
    await flushAsyncWork();

    expect(persistenceMocks.retryTurn).not.toHaveBeenCalled();
    expect(persistenceMocks.retryEntry).not.toHaveBeenCalled();
    expect(useTaleStore.getState().log).toEqual([playerEntry, oldGmEntry]);
    expect(useTaleStore.getState().totalLogCount).toBe(2);

    harness.cleanup();
  });

  describe("leaving the play screen during a retry", () => {
    const playerEntry: LogEntry = {
      id: "player-1",
      role: LogEntryRole.PLAYER,
      mode: LogEntryMode.DO,
      text: "Open the door",
    };
    const oldGmEntry: LogEntry = {
      id: "gm-old",
      role: LogEntryRole.GM,
      text: "It stays shut.",
    };

    beforeEach(() => {
      useTaleStore.setState({
        ...useTaleStore.getInitialState(),
        id: "tale-1",
        log: [playerEntry, oldGmEntry],
        totalLogCount: 2,
      });
      // Stream chunks reach the log straight away, so the test sees what was on screen.
      vi.stubGlobal("requestAnimationFrame", undefined);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /** A reply that streams `text`, then ends as cancelled once the screen closes. */
    function replyCancelledOnLeave(text?: string) {
      let leave!: () => void;
      llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
        if (text) callbacks.onStoryStream(text);
        await new Promise<void>((resolve) => {
          leave = resolve;
        });
        return {
          status: "aborted",
          error: new DOMException("Aborted", "AbortError"),
        };
      });
      return () => leave();
    }

    it("restores the retried reply when nothing came back yet", async () => {
      const finishCancel = replyCancelledOnLeave();
      const harness = renderSessionHarness();
      act(() => harness.controls.handleRetry());
      harness.cleanup();
      await act(async () => finishCancel());
      await flushAsyncWork();

      expect(persistenceMocks.retryTurn).not.toHaveBeenCalled();
      expect(useTaleStore.getState().log).toEqual([playerEntry, oldGmEntry]);
    });

    it("saves the part of the reply that was shown", async () => {
      persistenceMocks.retryTurn.mockResolvedValueOnce(undefined);
      const finishCancel = replyCancelledOnLeave("It opens halfway.");
      const harness = renderSessionHarness();
      act(() => harness.controls.handleRetry());
      harness.cleanup();
      await act(async () => finishCancel());
      await flushAsyncWork();

      expect(persistenceMocks.retryTurn).toHaveBeenCalledWith(
        "tale-1",
        [playerEntry, oldGmEntry],
        expect.any(Array),
      );
      const saved = persistenceMocks.retryTurn.mock.calls[0][2];
      expect(useTaleStore.getState().log).toEqual(saved);
      expect(saved.map((entry: LogEntry) => entry.text)).toEqual([
        "Open the door",
        "It opens halfway.",
      ]);
    });
  });

  describe("one-shot dice roll", () => {
    it("resets Roll after submitting and replaces an existing trailing roll", async () => {
      const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.72); // roll = 73
      persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
      persistenceMocks.completePendingTurn.mockResolvedValueOnce(undefined);
      llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
        callbacks.onStoryStream("The lock clicks open.");
        return { status: "completed" };
      });
      const harness = renderSessionHarness();

      try {
        act(() => {
          harness.controls.setAction({
            type: LogEntryMode.DO,
            isRolling: true,
          });
          harness.controls.setInput("Pick the lock [Roll: 12/100]");
        });
        await act(async () => {
          await harness.controls.handleSubmit();
        });
        await flushAsyncWork();

        expect(harness.controls.action.isRolling).toBe(false);
        expect(llmMocks.send).toHaveBeenCalledWith(
          {
            text: "Pick the lock [Roll: 73/100]",
            mode: LogEntryMode.DO,
          },
          expect.any(Object),
        );
      } finally {
        randomSpy.mockRestore();
        harness.cleanup();
      }
    });

    it("restores Roll when saving a submitted turn fails", async () => {
      persistenceMocks.saveTurn.mockRejectedValueOnce(new Error("Disk full"));
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const harness = renderSessionHarness();

      try {
        act(() => {
          harness.controls.setAction({
            type: LogEntryMode.DO,
            isRolling: true,
          });
          harness.controls.setInput("Kick the door");
        });
        await act(async () => {
          await harness.controls.handleSubmit();
        });

        expect(harness.controls.action.isRolling).toBe(true);
        expect(harness.controls.input).toBe("Kick the door");
        expect(llmMocks.send).not.toHaveBeenCalled();
      } finally {
        consoleError.mockRestore();
        harness.cleanup();
      }
    });

    it("never rolls for Story turns", async () => {
      useTaleStore.setState({
        log: [
          {
            id: "gm-1",
            role: LogEntryRole.GM,
            text: "The hall waits.",
            chainId: "gm-1",
          },
        ],
        totalLogCount: 1,
      });
      persistenceMocks.saveTurn.mockResolvedValue(undefined);
      persistenceMocks.completePendingTurn.mockResolvedValue(undefined);
      llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
        callbacks.onStoryStream("The lock jams.");
        return { status: "completed" };
      });
      const harness = renderSessionHarness();

      try {
        act(() => {
          harness.controls.setAction({
            type: LogEntryMode.STORY,
            isRolling: true,
          });
          harness.controls.setInput("You force the iron latch.");
        });
        await act(async () => {
          await harness.controls.handleSubmit();
        });
        await flushAsyncWork();

        expect(useTaleStore.getState().log[1].text).toBe(
          "\n\nYou force the iron latch. ",
        );
        expect(llmMocks.send).toHaveBeenCalledWith(
          {
            text: "\n\nYou force the iron latch. ",
            mode: LogEntryMode.CONTINUE,
          },
          expect.any(Object),
        );
      } finally {
        harness.cleanup();
      }
    });

    it("leaves an armed Roll untouched when pressing Continue", async () => {
      useTaleStore.setState({
        ...useTaleStore.getInitialState(),
        id: "tale-1",
        log: [
          {
            id: "gm-1",
            role: LogEntryRole.GM,
            text: "The bridge sways.",
          },
        ],
        totalLogCount: 1,
      });
      persistenceMocks.editEntry.mockResolvedValueOnce(undefined);
      persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
      llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
        callbacks.onStoryStream("Your boot catches a plank.");
        return { status: "completed" };
      });
      const harness = renderSessionHarness();

      try {
        act(() => {
          harness.controls.setAction({
            type: LogEntryMode.DO,
            isRolling: true,
          });
        });
        act(() => {
          harness.controls.handleContinue();
        });
        await flushAsyncWork();

        expect(harness.controls.action.isRolling).toBe(true);
        expect(llmMocks.send).toHaveBeenCalledWith(
          {
            text: "The bridge sways. ",
            mode: LogEntryMode.CONTINUE,
          },
          expect.any(Object),
        );
      } finally {
        harness.cleanup();
      }
    });
  });

  describe("per-tale composer drafts", () => {
    it("persists draft text, mode, and armed Roll across remounts", () => {
      const firstMount = renderSessionHarness();
      act(() => {
        firstMount.controls.setInput("Listen at the door");
        firstMount.controls.setAction({
          type: LogEntryMode.SAY,
          isRolling: true,
        });
      });
      firstMount.cleanup();

      const secondMount = renderSessionHarness();
      try {
        expect(secondMount.controls.input).toBe("Listen at the door");
        expect(secondMount.controls.action).toEqual({
          type: LogEntryMode.SAY,
          isRolling: true,
        });
      } finally {
        secondMount.cleanup();
      }
    });

    it("isolates drafts per tale when switching tales", () => {
      const harness = renderSessionHarness();
      try {
        act(() => {
          harness.controls.setInput("Draft for tale 1");
          harness.controls.setAction({
            type: LogEntryMode.DIRECT,
            isRolling: true,
          });
        });

        act(() => {
          useTaleStore.setState({
            ...useTaleStore.getInitialState(),
            id: "tale-2",
            name: "Second Tale",
          });
        });

        expect(harness.controls.input).toBe("");
        expect(harness.controls.action).toEqual({
          type: LogEntryMode.DO,
          isRolling: false,
        });

        act(() => {
          harness.controls.setInput("Draft for tale 2");
          harness.controls.setAction({
            type: LogEntryMode.STORY,
            isRolling: false,
          });
        });

        act(() => {
          useTaleStore.setState({
            ...useTaleStore.getInitialState(),
            id: "tale-1",
            name: "Tale",
          });
        });

        expect(harness.controls.input).toBe("Draft for tale 1");
        expect(harness.controls.action).toEqual({
          type: LogEntryMode.DIRECT,
          isRolling: true,
        });
      } finally {
        harness.cleanup();
      }
    });

    it("clears the draft text on submit while keeping the chosen mode", async () => {
      persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
      persistenceMocks.completePendingTurn.mockResolvedValueOnce(undefined);
      llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
        callbacks.onStoryStream("The guard turns around.");
        return { status: "completed" };
      });
      const harness = renderSessionHarness();

      try {
        act(() => {
          harness.controls.setAction({
            type: LogEntryMode.SAY,
            isRolling: true,
          });
          harness.controls.setInput("Who goes there?");
        });
        await act(async () => {
          await harness.controls.handleSubmit();
        });
        await flushAsyncWork();

        expect(harness.controls.input).toBe("");
        expect(harness.controls.action).toEqual({
          type: LogEntryMode.SAY,
          isRolling: false,
        });
        expect(useComposerDraftStore.getState().drafts["tale-1"]?.text).toBe(
          "",
        );
      } finally {
        harness.cleanup();
      }
    });

    it("restores a failed submit draft to its original tale without clobbering a switched tale", async () => {
      let rejectSave!: (error: Error) => void;
      persistenceMocks.saveTurn.mockReturnValueOnce(
        new Promise<void>((_resolve, reject) => {
          rejectSave = reject;
        }),
      );
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const harness = renderSessionHarness();

      try {
        act(() => {
          harness.controls.setAction({
            type: LogEntryMode.SAY,
            isRolling: true,
          });
          harness.controls.setInput("Hold the bridge!");
        });

        let submitting!: Promise<void>;
        act(() => {
          submitting = harness.controls.handleSubmit();
        });

        act(() => {
          useTaleStore.setState({
            ...useTaleStore.getInitialState(),
            id: "tale-2",
            name: "Other Tale",
          });
        });
        act(() => {
          harness.controls.setInput("Draft in tale 2");
        });

        await act(async () => {
          rejectSave(new Error("Disk full"));
          await submitting;
        });

        expect(harness.controls.input).toBe("Draft in tale 2");
        expect(useComposerDraftStore.getState().drafts["tale-1"]).toMatchObject(
          {
            text: "Hold the bridge!",
            action: { type: LogEntryMode.SAY, isRolling: true },
          },
        );
      } finally {
        consoleError.mockRestore();
        harness.cleanup();
      }
    });

    it("recovers a failed rolled submit alongside a newer unrolled draft without leaking Roll", async () => {
      let rejectSave!: (error: Error) => void;
      persistenceMocks.saveTurn.mockReturnValueOnce(
        new Promise<void>((_resolve, reject) => {
          rejectSave = reject;
        }),
      );
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const harness = renderSessionHarness();

      try {
        act(() => {
          harness.controls.setAction({
            type: LogEntryMode.DO,
            isRolling: true,
          });
          harness.controls.setInput("First attempt");
        });

        let submitting!: Promise<void>;
        act(() => {
          submitting = harness.controls.handleSubmit();
        });

        act(() => {
          harness.controls.setInput("Already typing something new");
        });

        await act(async () => {
          rejectSave(new Error("Disk full"));
          await submitting;
        });

        expect(harness.controls.input).toBe(
          "First attempt\n\nAlready typing something new",
        );
        expect(harness.controls.action).toEqual({
          type: LogEntryMode.DO,
          isRolling: false,
        });
      } finally {
        consoleError.mockRestore();
        harness.cleanup();
      }
    });

    it("persists undone player text and mode across remounts", () => {
      persistenceMocks.undoToEntryCount.mockResolvedValueOnce(undefined);
      useTaleStore.setState({
        ...useTaleStore.getInitialState(),
        id: "tale-1",
        log: [
          {
            id: "player-1",
            role: LogEntryRole.PLAYER,
            mode: LogEntryMode.SAY,
            text: "Stand down.",
          },
        ],
        totalLogCount: 1,
      });

      const firstMount = renderSessionHarness();
      act(() => {
        firstMount.controls.handleUndo();
      });
      firstMount.cleanup();

      const secondMount = renderSessionHarness();
      try {
        expect(secondMount.controls.input).toBe("Stand down.");
        expect(secondMount.controls.action.type).toBe(LogEntryMode.SAY);
      } finally {
        secondMount.cleanup();
      }
    });

    it("reconciles an interrupted submission against the saved tale log", () => {
      localStorage.setItem(
        "composer-draft:tale-1",
        JSON.stringify({
          text: "",
          action: { type: LogEntryMode.SAY, isRolling: false },
          updatedAt: 100,
          pending: {
            id: "entry-unsaved",
            text: "Hold the gate!",
            action: { type: LogEntryMode.SAY, isRolling: true },
          },
        }),
      );
      localStorage.setItem(
        "composer-draft:tale-2",
        JSON.stringify({
          text: "",
          action: { type: LogEntryMode.DO, isRolling: false },
          updatedAt: 100,
          pending: {
            id: "entry-saved",
            text: "Already saved turn",
            action: { type: LogEntryMode.DO, isRolling: true },
          },
        }),
      );
      useComposerDraftStore.getState().hydrateDrafts();

      // Entry missing from tale-1 log -> restored to composer with original Roll.
      const unsavedHarness = renderSessionHarness();
      try {
        expect(unsavedHarness.controls.input).toBe("Hold the gate!");
        expect(unsavedHarness.controls.action).toEqual({
          type: LogEntryMode.SAY,
          isRolling: true,
        });
      } finally {
        unsavedHarness.cleanup();
      }

      // Entry already saved in tale-2 log -> cleared without restoring duplicate text.
      useTaleStore.setState({
        ...useTaleStore.getInitialState(),
        id: "tale-2",
        log: [
          {
            id: "entry-saved",
            role: LogEntryRole.PLAYER,
            mode: LogEntryMode.DO,
            text: "Already saved turn",
          },
        ],
        totalLogCount: 1,
      });
      const savedHarness = renderSessionHarness();
      try {
        expect(savedHarness.controls.input).toBe("");
        expect(savedHarness.controls.action).toEqual({
          type: LogEntryMode.DO,
          isRolling: false,
        });
        expect(
          useComposerDraftStore.getState().drafts["tale-2"],
        ).toBeUndefined();
      } finally {
        savedHarness.cleanup();
      }
    });
  });
});
