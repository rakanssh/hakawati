import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action } from "@/lib/play-utils";
import { LogEntryMode } from "@/types/log.type";
import type { useSpeechRecorder } from "@/hooks/useSpeechRecorder";
import { usePlayActivityStore } from "@/store/usePlayActivityStore";
import { PlayInputControls } from "./play-input-controls";

const speech = vi.hoisted(() => ({
  status: "transcribing" as "idle" | "transcribing",
  cancel: vi.fn(),
}));

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (value: TemplateStringsArray | { message?: string } | string) =>
      typeof value === "string"
        ? value
        : Array.isArray(value)
          ? value.join("")
          : ((value as { message?: string }).message ?? ""),
  }),
}));

vi.mock("@/hooks/useSpeechRecorder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useSpeechRecorder")>()),
  useSpeechRecorder: (): ReturnType<typeof useSpeechRecorder> => ({
    status: speech.status,
    elapsedSeconds: 0,
    level: 0,
    isRecording: false,
    isTranscribing: speech.status === "transcribing",
    start: vi.fn(),
    stop: vi.fn(),
    cancel: speech.cancel,
    toggle: vi.fn(),
  }),
}));

describe("PlayInputControls while transcribing", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    speech.status = "transcribing";
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    speech.cancel.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <PlayInputControls
          action={{ type: LogEntryMode.DO, isRolling: false }}
          setAction={vi.fn()}
          input=""
          setInput={vi.fn()}
          onSubmit={vi.fn()}
          loading={false}
          saving={false}
          onContinue={vi.fn()}
          onRetry={vi.fn()}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
        />,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers a way out of a transcription that is taking too long", () => {
    const cancel = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Cancel transcription"]',
    );
    expect(cancel).not.toBeNull();

    act(() => cancel!.click());
    expect(speech.cancel).toHaveBeenCalledTimes(1);
  });

  it("cancels the transcription with Escape", () => {
    expect(usePlayActivityStore.getState().speech).toBe(1);
    act(() => {
      globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(speech.cancel).toHaveBeenCalledTimes(1);
  });
});

describe("PlayInputControls when locked", () => {
  let root: Root;
  let container: HTMLDivElement;
  const onSubmit = vi.fn();
  const onContinue = vi.fn();
  const onRetry = vi.fn();
  const onUndo = vi.fn();
  const onRedo = vi.fn();

  beforeEach(() => {
    speech.status = "idle";
    onSubmit.mockClear();
    onContinue.mockClear();
    onRetry.mockClear();
    onUndo.mockClear();
    onRedo.mockClear();
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <PlayInputControls
          action={{ type: LogEntryMode.DO, isRolling: false }}
          setAction={vi.fn()}
          input="Draft action"
          setInput={vi.fn()}
          onSubmit={onSubmit}
          loading={false}
          saving={false}
          locked={true}
          onContinue={onContinue}
          onRetry={onRetry}
          onUndo={onUndo}
          onRedo={onRedo}
        />,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("disables submit and history buttons and shortcuts while keeping the textarea editable", () => {
    const submit = container.querySelector<HTMLButtonElement>(
      'button[data-composer-send=""]',
    );
    const undo = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Undo"]',
    );
    const retry = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Retry"]',
    );
    const redo = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Redo"]',
    );
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[data-composer-input=""]',
    );

    expect(submit?.disabled).toBe(true);
    expect(undo?.disabled).toBe(true);
    expect(retry?.disabled).toBe(true);
    expect(redo?.disabled).toBe(true);
    expect(textarea?.disabled).toBe(false);
    expect(textarea?.readOnly).toBe(false);

    act(() => {
      textarea!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      globalThis.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true }),
      );
      globalThis.dispatchEvent(
        new KeyboardEvent("keydown", { key: "y", ctrlKey: true }),
      );
      globalThis.dispatchEvent(
        new KeyboardEvent("keydown", { key: "r", ctrlKey: true }),
      );
    });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onContinue).not.toHaveBeenCalled();
    expect(onUndo).not.toHaveBeenCalled();
    expect(onRedo).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();
  });
});

describe("PlayInputControls keyboard shortcuts", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    speech.status = "idle";
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderInteractive({
    initialAction = { type: LogEntryMode.DO, isRolling: false },
    loading = false,
    locked = false,
  }: {
    initialAction?: Action;
    loading?: boolean;
    locked?: boolean;
  } = {}) {
    let latestAction = initialAction;
    const onActionChange = vi.fn();

    function Harness() {
      const [action, setActionState] = useState<Action>(initialAction);
      const [input, setInput] = useState("");
      latestAction = action;
      return (
        <PlayInputControls
          action={action}
          setAction={(next) => {
            onActionChange(next);
            setActionState(next);
          }}
          input={input}
          setInput={setInput}
          onSubmit={vi.fn()}
          loading={loading}
          saving={false}
          locked={locked}
          onContinue={vi.fn()}
          onRetry={vi.fn()}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
        />
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    return {
      get action() {
        return latestAction;
      },
      onActionChange,
      textarea: () =>
        container.querySelector<HTMLTextAreaElement>(
          'textarea[data-composer-input=""]',
        )!,
    };
  }

  function pressShortcut(
    target: EventTarget,
    init: KeyboardEventInit,
  ): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  }

  it("switches modes with Alt+1..4 and toggles Roll with Alt+D while focused in the composer", () => {
    const harness = renderInteractive();
    const textarea = harness.textarea();
    textarea.focus();

    const speakEvent = pressShortcut(textarea, {
      code: "Digit2",
      key: "2",
      altKey: true,
    });
    expect(speakEvent.defaultPrevented).toBe(true);
    expect(harness.action).toEqual({
      type: LogEntryMode.SAY,
      isRolling: false,
    });

    // Uses physical KeyD even if key is non-Latin (Arabic) or macOS Option output.
    const rollOn = pressShortcut(textarea, {
      code: "KeyD",
      key: "ي",
      altKey: true,
    });
    expect(rollOn.defaultPrevented).toBe(true);
    expect(harness.action).toEqual({
      type: LogEntryMode.SAY,
      isRolling: true,
    });

    // Alt+3 selects Story and clears Roll.
    pressShortcut(textarea, { code: "Digit3", key: "3", altKey: true });
    expect(harness.action).toEqual({
      type: LogEntryMode.STORY,
      isRolling: false,
    });

    // Alt+4 selects Direct and Alt+1 returns to Act.
    pressShortcut(textarea, { code: "Digit4", key: "4", altKey: true });
    expect(harness.action).toEqual({
      type: LogEntryMode.DIRECT,
      isRolling: false,
    });

    pressShortcut(textarea, { code: "Digit1", key: "1", altKey: true });
    expect(harness.action).toEqual({
      type: LogEntryMode.DO,
      isRolling: false,
    });
  });

  it("works when unfocused and while locked for memory backfill", () => {
    const harness = renderInteractive({ locked: true });

    pressShortcut(globalThis, { code: "Digit4", key: "4", altKey: true });
    pressShortcut(globalThis, { code: "KeyD", key: "d", altKey: true });

    expect(harness.action).toEqual({
      type: LogEntryMode.DIRECT,
      isRolling: true,
    });
  });

  it("does not toggle Roll in Story mode or while generating", () => {
    const storyHarness = renderInteractive({
      initialAction: { type: LogEntryMode.STORY, isRolling: false },
    });
    const storyRollEvent = pressShortcut(storyHarness.textarea(), {
      code: "KeyD",
      key: "∂",
      altKey: true,
    });
    expect(storyRollEvent.defaultPrevented).toBe(true);
    expect(storyHarness.onActionChange).not.toHaveBeenCalled();

    const loadingHarness = renderInteractive({ loading: true });
    const loadingRollEvent = pressShortcut(loadingHarness.textarea(), {
      code: "KeyD",
      key: "d",
      altKey: true,
    });
    expect(loadingRollEvent.defaultPrevented).toBe(true);
    expect(loadingHarness.onActionChange).not.toHaveBeenCalled();

    // Mode switching still works while loading.
    pressShortcut(loadingHarness.textarea(), {
      code: "Digit2",
      key: "2",
      altKey: true,
    });
    expect(loadingHarness.action.type).toBe(LogEntryMode.SAY);
  });

  it("ignores AltGr, extra modifiers, repeats, dialogs, other editors, and transcription lock", () => {
    const harness = renderInteractive();

    // AltGr (ctrl+alt), meta+alt, shift+alt, repeat
    pressShortcut(globalThis, {
      code: "Digit2",
      altKey: true,
      ctrlKey: true,
    });
    pressShortcut(globalThis, {
      code: "Digit2",
      altKey: true,
      metaKey: true,
    });
    pressShortcut(globalThis, {
      code: "Digit2",
      altKey: true,
      shiftKey: true,
    });
    const repeatEvent = pressShortcut(harness.textarea(), {
      code: "Digit2",
      altKey: true,
      repeat: true,
    });
    expect(repeatEvent.defaultPrevented).toBe(true);
    expect(harness.onActionChange).not.toHaveBeenCalled();

    // Open dialog blocks composer shortcuts
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    try {
      pressShortcut(globalThis, { code: "Digit2", altKey: true });
      pressShortcut(globalThis, { code: "KeyD", altKey: true });
      expect(harness.onActionChange).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }

    // Other inputs, textareas, and contenteditable elements block composer shortcuts
    const otherInput = document.createElement("input");
    const otherTextarea = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(otherInput, otherTextarea, editable);
    try {
      otherInput.focus();
      pressShortcut(otherInput, { code: "Digit2", altKey: true });
      otherTextarea.focus();
      pressShortcut(otherTextarea, { code: "KeyD", altKey: true });
      pressShortcut(editable, { code: "Digit3", altKey: true });
      expect(harness.onActionChange).not.toHaveBeenCalled();
    } finally {
      otherInput.remove();
      otherTextarea.remove();
      editable.remove();
    }

    // Active speech transcription disables composer shortcuts
    speech.status = "transcribing";
    const lockedHarness = renderInteractive();
    pressShortcut(globalThis, { code: "Digit2", altKey: true });
    pressShortcut(globalThis, { code: "KeyD", altKey: true });
    expect(lockedHarness.onActionChange).not.toHaveBeenCalled();
  });

  it("exposes shortcut hints and aria-keyshortcuts on desktop controls", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      renderInteractive();

      const actTab = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Act"]',
      );
      const speak = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Speak"]',
      );
      const story = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Story"]',
      );
      const direct = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Direct"]',
      );
      const roll = container.querySelector<HTMLButtonElement>(
        'button[data-composer-roll=""]',
      );
      const retry = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Retry"]',
      );

      expect(actTab?.getAttribute("aria-keyshortcuts")).toBe("Alt+1");
      expect(speak?.getAttribute("aria-keyshortcuts")).toBe("Alt+2");
      expect(story?.getAttribute("aria-keyshortcuts")).toBe("Alt+3");
      expect(direct?.getAttribute("aria-keyshortcuts")).toBe("Alt+4");
      expect(roll?.getAttribute("aria-keyshortcuts")).toBe("Alt+D");
      expect(actTab?.title).toBe("");

      act(() => {
        actTab!.focus();
      });
      const actTooltip = document.body.querySelector(
        '[data-slot="tooltip-content"]',
      );
      expect(
        actTooltip?.querySelector('[role="tooltip"]')?.textContent,
      ).toMatch(/^Act(Alt\+1|⌥1)$/);
      expect(actTooltip?.querySelector("span.opacity-70")?.textContent).toMatch(
        /^(Alt\+1|⌥1)$/,
      );

      act(() => {
        retry!.focus();
      });
      const retryTooltip = document.body.querySelector(
        '[data-slot="tooltip-content"]',
      );
      expect(
        retryTooltip?.querySelector('[role="tooltip"]')?.textContent,
      ).toMatch(/^Retry(Ctrl\+R|⌘R)$/);
      expect(
        retryTooltip?.querySelector("span.opacity-70")?.textContent,
      ).toMatch(/^(Ctrl\+R|⌘R)$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps plain Retry 1-click and steers Retry via the split trigger or Ctrl+Shift+R", () => {
    const onRetry = vi.fn();
    function Harness() {
      const [action, setAction] = useState<Action>({
        type: LogEntryMode.DO,
        isRolling: false,
      });
      const [input, setInput] = useState("");
      return (
        <PlayInputControls
          action={action}
          setAction={setAction}
          input={input}
          setInput={setInput}
          onSubmit={vi.fn()}
          loading={false}
          saving={false}
          onContinue={vi.fn()}
          onRetry={onRetry}
          onUndo={vi.fn()}
          onRedo={vi.fn()}
        />
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    const retryButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Retry"]',
    )!;
    act(() => retryButton.click());
    expect(onRetry).toHaveBeenLastCalledWith();

    // Open steer popover via split chevron trigger, confirm second click closes it, then reopen and click a quick chip.
    const steerTrigger = container.querySelector<HTMLButtonElement>(
      'button[data-steer-retry-trigger=""]',
    )!;
    const clickTrigger = () => {
      act(() => {
        steerTrigger.dispatchEvent(
          new Event("pointerdown", { bubbles: true, cancelable: true }),
        );
        steerTrigger.click();
      });
    };
    clickTrigger();
    expect(
      document.body.querySelector('[data-steer-retry-popover=""]'),
    ).not.toBeNull();
    clickTrigger();
    expect(
      document.body.querySelector('[data-steer-retry-popover=""]'),
    ).toBeNull();
    clickTrigger();

    const chips = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>(
        'button[data-steer-chip=""]',
      ),
    );
    expect(chips.length).toBeGreaterThanOrEqual(5);
    act(() => chips[0].click());
    expect(onRetry).toHaveBeenLastCalledWith(
      "Keep this passage shorter and tighter.",
    );

    // Open via Ctrl+Shift+R and submit custom one-shot guidance.
    const steerShortcut = pressShortcut(globalThis, {
      code: "KeyR",
      key: "R",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(steerShortcut.defaultPrevented).toBe(true);

    const steerInput = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="What should change?"]',
    )!;
    expect(steerInput).not.toBeNull();
    const form = steerInput.closest("form")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(steerInput, "Focus on the guard's reaction");
      steerInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(onRetry).toHaveBeenLastCalledWith("Focus on the guard's reaction");
  });
});
