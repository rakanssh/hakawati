import { i18n } from "@lingui/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiPreset, ApiType } from "@/types/api.type";
import { LogEntryMode, LogEntryRole, type LogEntry } from "@/types/log.type";
import { useTaleStore } from "@/store/useTaleStore";
import {
  activeTakeNote,
  usePassageTakesStore,
} from "@/store/usePassageTakesStore";
import { useSettingsStore } from "@/store/useSettingsStore";

i18n.load("en", {});
i18n.activate("en");

const llmMocks = vi.hoisted(() => ({
  send: vi.fn(),
  cancel: vi.fn(),
}));

const repositoryMocks = vi.hoisted(() => ({
  getLogEntries: vi.fn(),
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

vi.mock("@/repositories/tale.repository", () => ({
  getLogEntries: repositoryMocks.getLogEntries,
}));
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
    usePassageTakesStore.getState().clearTakes();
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

  describe("retrying and continuing without a user turn", () => {
    it.each(["handleRetry", "handleContinue"] as const)(
      "generates an opening reply via %s when the log is empty",
      async (method) => {
        persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
        llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onStoryStream("Fog creeps across the harbor.");
          return { status: "completed" };
        });
        const harness = renderSessionHarness();

        try {
          act(() => harness.controls[method]());
          await flushAsyncWork();

          expect(llmMocks.send).toHaveBeenCalledWith(
            { text: "Begin the story.", mode: LogEntryMode.DIRECT },
            expect.any(Object),
          );
          expect(
            useTaleStore.getState().log.map((entry) => entry.text),
          ).toEqual(["Fog creeps across the harbor."]);
          expect(persistenceMocks.saveTurn).toHaveBeenCalledWith("tale-1", [
            expect.objectContaining({ text: "Fog creeps across the harbor." }),
          ]);
        } finally {
          harness.cleanup();
        }
      },
    );

    it.each(["handleRetry", "handleContinue"] as const)(
      "resends a trailing player or Direct entry via %s after its reply was undone",
      async (method) => {
        const directEntry: LogEntry = {
          id: "direct-1",
          role: LogEntryRole.PLAYER,
          text: "Start in a rainy tavern.",
        };
        useTaleStore.setState({ log: [directEntry], totalLogCount: 1 });
        persistenceMocks.saveTurn.mockResolvedValueOnce(undefined);
        llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onStoryStream("Rain drums against the tavern shutters.");
          return { status: "completed" };
        });
        const harness = renderSessionHarness();

        try {
          act(() => harness.controls[method]());
          await flushAsyncWork();

          expect(llmMocks.send).toHaveBeenCalledWith(
            { text: "Start in a rainy tavern.", mode: LogEntryMode.DIRECT },
            expect.any(Object),
          );
          expect(
            useTaleStore.getState().log.map((entry) => entry.text),
          ).toEqual([
            "Start in a rainy tavern.",
            "Rain drums against the tavern shutters.",
          ]);
          expect(persistenceMocks.saveTurn).toHaveBeenCalledWith("tale-1", [
            expect.objectContaining({
              text: "Rain drums against the tavern shutters.",
            }),
          ]);
        } finally {
          harness.cleanup();
        }
      },
    );

    it("retries a standalone opening GM entry and preserves it on abort or empty error", async () => {
      const opening: LogEntry = {
        id: "gm-opening",
        role: LogEntryRole.GM,
        text: "First opening.",
        chainId: "gm-opening",
      };
      useTaleStore.setState({ log: [opening], totalLogCount: 1 });
      persistenceMocks.retryEntry.mockResolvedValueOnce(undefined);
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      llmMocks.send
        .mockResolvedValueOnce({
          status: "aborted",
          error: new DOMException("Aborted", "AbortError"),
        })
        .mockImplementationOnce(async (_message, callbacks) => {
          const error = new Error("Provider down");
          callbacks.onError(error);
          return { status: "error", error };
        })
        .mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onStoryStream("Second opening.");
          return { status: "completed" };
        });
      const harness = renderSessionHarness();

      try {
        act(() => harness.controls.handleRetry());
        await flushAsyncWork();
        expect(useTaleStore.getState().log).toEqual([opening]);
        expect(persistenceMocks.retryEntry).not.toHaveBeenCalled();

        act(() => harness.controls.handleRetry());
        await flushAsyncWork();
        expect(useTaleStore.getState().log).toEqual([opening]);
        expect(persistenceMocks.retryEntry).not.toHaveBeenCalled();

        act(() => harness.controls.handleRetry());
        await flushAsyncWork();
        expect(llmMocks.send).toHaveBeenLastCalledWith(
          { text: "Begin the story.", mode: LogEntryMode.DIRECT },
          expect.any(Object),
        );
        expect(persistenceMocks.retryEntry).toHaveBeenCalledWith(
          "tale-1",
          opening,
          expect.objectContaining({ text: "Second opening." }),
        );
        expect(useTaleStore.getState().log.map((entry) => entry.text)).toEqual([
          "Second opening.",
        ]);
      } finally {
        consoleError.mockRestore();
        harness.cleanup();
      }
    });

    it("loads stored tail entries before retrying when the loaded window is empty", async () => {
      const olderPlayer: LogEntry = {
        id: "player-older",
        role: LogEntryRole.PLAYER,
        mode: LogEntryMode.DO,
        text: "Knock on the gate",
      };
      const olderGm: LogEntry = {
        id: "gm-older",
        role: LogEntryRole.GM,
        text: "No answer.",
      };
      useTaleStore.setState({
        log: [],
        oldestLoadedIndex: 10,
        totalLogCount: 10,
      });
      repositoryMocks.getLogEntries.mockResolvedValueOnce([
        olderPlayer,
        olderGm,
      ]);
      persistenceMocks.retryTurn.mockResolvedValueOnce(undefined);
      llmMocks.send.mockImplementationOnce(async (_message, callbacks) => {
        callbacks.onStoryStream("Footsteps approach.");
        return { status: "completed" };
      });
      const harness = renderSessionHarness();

      try {
        act(() => harness.controls.handleRetry());
        await flushAsyncWork();

        expect(repositoryMocks.getLogEntries).toHaveBeenCalledWith(
          "tale-1",
          8,
          2,
        );
        expect(llmMocks.send).toHaveBeenCalledWith(
          { text: "Knock on the gate", mode: LogEntryMode.DO },
          expect.any(Object),
        );
        expect(persistenceMocks.retryTurn).toHaveBeenCalledWith(
          "tale-1",
          [olderPlayer, olderGm],
          [
            olderPlayer,
            expect.objectContaining({ text: "Footsteps approach." }),
          ],
        );
      } finally {
        harness.cleanup();
      }
    });

    it("keeps the last GM entry intact when Retry runs with no narrator model configured", () => {
      const opening: LogEntry = {
        id: "gm-opening",
        role: LogEntryRole.GM,
        text: "Do not drop me.",
      };
      useTaleStore.setState({ log: [opening], totalLogCount: 1 });
      useSettingsStore.setState(useSettingsStore.getInitialState());
      const harness = renderSessionHarness();

      try {
        act(() => harness.controls.handleRetry());
        expect(llmMocks.send).not.toHaveBeenCalled();
        expect(useTaleStore.getState().log).toEqual([opening]);
      } finally {
        harness.cleanup();
      }
    });
  });

  describe("steered retry and passage swipes", () => {
    it("passes an ephemeral steerNote on steered retry and omits it on plain retry", async () => {
      const playerEntry: LogEntry = {
        id: "player-1",
        role: LogEntryRole.PLAYER,
        mode: LogEntryMode.DO,
        text: "Open the chest",
      };
      const firstGm: LogEntry = {
        id: "gm-1",
        role: LogEntryRole.GM,
        text: "It is full of coins.",
      };
      useTaleStore.setState({
        log: [playerEntry, firstGm],
        totalLogCount: 2,
      });
      persistenceMocks.retryTurn.mockResolvedValue(undefined);
      llmMocks.send
        .mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onStoryStream("A trap snaps shut.");
          return { status: "completed" };
        })
        .mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onStoryStream("Dust rises from the lid.");
          return { status: "completed" };
        });
      const harness = renderSessionHarness();

      try {
        act(() => harness.controls.handleRetry("Raise the stakes"));
        await flushAsyncWork();

        expect(llmMocks.send).toHaveBeenNthCalledWith(
          1,
          {
            text: "Open the chest",
            mode: LogEntryMode.DO,
            steerNote: "Raise the stakes",
          },
          expect.any(Object),
        );

        act(() => harness.controls.handleRetry());
        await flushAsyncWork();

        expect(llmMocks.send).toHaveBeenNthCalledWith(
          2,
          { text: "Open the chest", mode: LogEntryMode.DO },
          expect.any(Object),
        );
      } finally {
        harness.cleanup();
      }
    });

    it("keeps each take's writing guidance and shows it for the active take", async () => {
      const playerEntry: LogEntry = {
        id: "player-1",
        role: LogEntryRole.PLAYER,
        mode: LogEntryMode.DO,
        text: "Open the chest",
      };
      useTaleStore.setState({
        log: [
          playerEntry,
          { id: "gm-1", role: LogEntryRole.GM, text: "It is full of coins." },
        ],
        totalLogCount: 2,
      });
      persistenceMocks.retryTurn.mockResolvedValue(undefined);
      persistenceMocks.retryEntry.mockResolvedValue(undefined);
      llmMocks.send
        .mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onStoryStream("A trap snaps shut.");
          return { status: "completed" };
        })
        .mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onStoryStream("Dust rises from the lid.");
          return { status: "completed" };
        });
      const harness = renderSessionHarness();
      const activeNote = () =>
        activeTakeNote(usePassageTakesStore.getState().active);

      try {
        act(() => harness.controls.handleRetry("  Raise the stakes "));
        await flushAsyncWork();
        expect(activeNote()).toBe("Raise the stakes");

        act(() => harness.controls.handleRetry());
        await flushAsyncWork();
        expect(usePassageTakesStore.getState().active?.takes).toHaveLength(3);
        expect(activeNote()).toBeUndefined();

        await act(async () => {
          await harness.controls.handleSelectTake(1);
        });
        expect(activeNote()).toBe("Raise the stakes");

        await act(async () => {
          await harness.controls.handleSelectTake(0);
        });
        expect(activeNote()).toBeUndefined();
      } finally {
        harness.cleanup();
      }
    });

    it("keeps alternate takes on retry, restores GM actionState when switching, and clears on next turn", async () => {
      const playerEntry: LogEntry = {
        id: "player-1",
        role: LogEntryRole.PLAYER,
        mode: LogEntryMode.DO,
        text: "Drink the vial",
      };
      const take1: LogEntry = {
        id: "gm-1",
        role: LogEntryRole.GM,
        text: "Bitter poison burns your throat.",
        actions: [{ type: "MODIFY_STAT", payload: { name: "HP", value: -20 } }],
        actionState: {
          before: {
            stats: [{ name: "HP", value: 100, range: [0, 100] }],
            inventory: [],
          },
          after: {
            stats: [{ name: "HP", value: 80, range: [0, 100] }],
            inventory: [],
          },
        },
      };
      useTaleStore.setState({
        stats: [{ name: "HP", value: 80, range: [0, 100] }],
        inventory: [],
        log: [playerEntry, take1],
        totalLogCount: 2,
      });
      persistenceMocks.retryTurn.mockResolvedValue(undefined);
      persistenceMocks.retryEntry.mockResolvedValue(undefined);
      persistenceMocks.saveTurn.mockResolvedValue(undefined);
      persistenceMocks.completePendingTurn.mockResolvedValue(undefined);
      llmMocks.send
        .mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onActionsReady([
            { type: "MODIFY_STAT", payload: { name: "HP", value: -5 } },
          ]);
          callbacks.onStoryStream("A mild sting fades quickly.");
          return { status: "completed" };
        })
        .mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onStoryStream("You step outside.");
          return { status: "completed" };
        });
      const harness = renderSessionHarness();

      try {
        act(() => harness.controls.handleRetry());
        await flushAsyncWork();

        const takesState = usePassageTakesStore.getState().active;
        expect(takesState?.takes).toHaveLength(2);
        expect(takesState?.activeIndex).toBe(1);
        expect(useTaleStore.getState().stats[0].value).toBe(95);
        expect(useTaleStore.getState().log.at(-1)?.text).toBe(
          "A mild sting fades quickly.",
        );

        // Switch back to take 1 -> restores HP = 80 and persists via retryEntry.
        await act(async () => {
          await harness.controls.handleSelectTake(0);
        });
        expect(usePassageTakesStore.getState().active?.activeIndex).toBe(0);
        expect(useTaleStore.getState().stats[0].value).toBe(80);
        expect(useTaleStore.getState().log.at(-1)?.text).toBe(
          "Bitter poison burns your throat.",
        );
        expect(persistenceMocks.retryEntry).toHaveBeenLastCalledWith(
          "tale-1",
          expect.objectContaining({ text: "A mild sting fades quickly." }),
          take1,
        );

        // Failed swap rolls back locally when log was not reloaded, and reconciles activeIndex after a reload.
        persistenceMocks.retryEntry.mockRejectedValueOnce(
          new Error("Disk full"),
        );
        const consoleError = vi
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        await act(async () => {
          await harness.controls.handleSelectTake(1);
        });
        expect(usePassageTakesStore.getState().active?.activeIndex).toBe(0);
        expect(useTaleStore.getState().stats[0].value).toBe(80);
        expect(useTaleStore.getState().log.at(-1)?.id).toBe("gm-1");

        // Simulate showSavedTale reloading the saved tail before retryEntry rejects.
        persistenceMocks.retryEntry.mockImplementationOnce(async () => {
          useTaleStore.setState({
            log: [playerEntry, take1],
            stats: [{ name: "HP", value: 80, range: [0, 100] }],
          });
          throw new Error("Reloaded saved tale");
        });
        await act(async () => {
          await harness.controls.handleSelectTake(1);
        });
        consoleError.mockRestore();
        expect(usePassageTakesStore.getState().active?.activeIndex).toBe(0);
        expect(useTaleStore.getState().log.at(-1)?.id).toBe("gm-1");

        // Submitting the next turn clears in-memory alternate takes once saved.
        act(() => harness.controls.setInput("Leave the room"));
        await act(async () => {
          await harness.controls.handleSubmit();
        });
        await flushAsyncWork();
        expect(usePassageTakesStore.getState().active).toBeNull();
      } finally {
        harness.cleanup();
      }
    });

    it("preserves manual stat/inventory edits, live rewrites, chapter index, and prior takes across errors", async () => {
      const playerEntry: LogEntry = {
        id: "player-1",
        role: LogEntryRole.PLAYER,
        mode: LogEntryMode.DO,
        text: "Drink the vial",
      };
      const take1: LogEntry = {
        id: "gm-1",
        role: LogEntryRole.GM,
        text: "Bitter poison burns your throat.",
        memory: {
          fromId: "player-1",
          text: "You drank the vial.",
        },
        actions: [{ type: "MODIFY_STAT", payload: { name: "HP", value: -20 } }],
        actionState: {
          before: {
            stats: [{ name: "HP", value: 100, range: [0, 100] }],
            inventory: [],
          },
          after: {
            stats: [{ name: "HP", value: 80, range: [0, 100] }],
            inventory: [],
          },
        },
      };
      useTaleStore.setState({
        stats: [{ name: "HP", value: 80, range: [0, 100] }],
        inventory: [],
        log: [playerEntry, take1],
        memoryChapters: [
          {
            endEntryId: "gm-1",
            startIndex: 0,
            endIndex: 1,
            fromId: "player-1",
            text: "You drank the vial.",
          },
        ],
        totalLogCount: 2,
      });
      persistenceMocks.retryTurn.mockResolvedValue(undefined);
      persistenceMocks.retryEntry.mockResolvedValue(undefined);
      llmMocks.send
        .mockImplementationOnce(async (_message, callbacks) => {
          callbacks.onActionsReady([
            { type: "MODIFY_STAT", payload: { name: "HP", value: -5 } },
          ]);
          callbacks.onStoryStream("A mild sting fades quickly.");
          return { status: "completed" };
        })
        .mockImplementationOnce(async (_message, callbacks) => {
          const error = new Error("Rate limited");
          callbacks.onError(error);
          return { status: "error", error };
        });
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const harness = renderSessionHarness();

      try {
        // Retry 1 -> creates take 2.
        act(() => harness.controls.handleRetry());
        await flushAsyncWork();
        expect(usePassageTakesStore.getState().active?.takes).toHaveLength(2);
        const take2Id = useTaleStore.getState().log.at(-1)!.id;

        // Empty provider error on retry 2 restores take 2 and keeps prior takes.
        act(() => harness.controls.handleRetry());
        await flushAsyncWork();
        expect(useTaleStore.getState().log.at(-1)?.id).toBe(take2Id);
        expect(usePassageTakesStore.getState().active?.takes).toHaveLength(2);

        // Failed submit save keeps active takes intact.
        persistenceMocks.saveTurn.mockRejectedValueOnce(new Error("Disk full"));
        act(() => harness.controls.setInput("Leave the room"));
        await act(async () => {
          await harness.controls.handleSubmit();
        });
        expect(usePassageTakesStore.getState().active?.takes).toHaveLength(2);

        // Live edit (e.g. Assistant rewrite) and manual inventory/stat edits survive take switch.
        act(() => {
          useTaleStore
            .getState()
            .updateLogEntry(take2Id, { text: "Assistant polished take 2." });
          useTaleStore.getState().modifyStat("HP", -45); // 95 -> 50
          useTaleStore.getState().addToInventory("Antidote");
        });

        await act(async () => {
          await harness.controls.handleSelectTake(0);
        });
        expect(useTaleStore.getState().stats[0].value).toBe(50);
        expect(useTaleStore.getState().inventory.map((i) => i.name)).toEqual([
          "Antidote",
        ]);
        // Chapter index is restored when returning to take 1.
        expect(
          useTaleStore
            .getState()
            .memoryChapters.map((chapter) => chapter.endEntryId),
        ).toEqual(["gm-1"]);

        // Switching back to take 2 preserves the Assistant rewrite and manual edits.
        await act(async () => {
          await harness.controls.handleSelectTake(1);
        });
        expect(useTaleStore.getState().log.at(-1)?.text).toBe(
          "Assistant polished take 2.",
        );
        expect(useTaleStore.getState().stats[0].value).toBe(50);
        expect(useTaleStore.getState().inventory.map((i) => i.name)).toEqual([
          "Antidote",
        ]);
      } finally {
        consoleError.mockRestore();
        harness.cleanup();
      }
    });
  });
});
