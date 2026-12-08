import {
  act,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action } from "@/lib/play-utils";
import type { useSpeechRecorder } from "@/hooks/useSpeechRecorder";
import type { SparkIdea } from "@/services/llm/sparkIdeas";
import { usePlayActivityStore } from "@/store/usePlayActivityStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTaleStore } from "@/store/useTaleStore";
import { ApiPreset, ApiType } from "@/types/api.type";
import { LogEntryMode, LogEntryRole } from "@/types/log.type";
import { PlayInputControls } from "./play-input-controls";

const sparkMock = vi.hoisted(() => vi.fn());
const device = vi.hoisted(() => ({ platform: "web" }));
const speech = vi.hoisted(() => ({
  status: "idle" as "idle" | "transcribing",
  cancel: vi.fn(),
}));

vi.mock("@/services/llm/sparkIdeas", () => ({
  generateSparkIdeas: sparkMock,
}));

vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  detectPlatform: () => device.platform,
  isMacPlatform: () => device.platform === "macos",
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

const ACT: Action = { type: LogEntryMode.DO, isRolling: false };

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  device.platform = "web";
  speech.status = "idle";
  speech.cancel.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  useSettingsStore.setState(useSettingsStore.getInitialState());
  useTaleStore.setState(useTaleStore.getInitialState());
});

function renderComposer({
  action: initialAction = ACT,
  input: initialInput = "",
  loading = false,
  locked = false,
}: {
  action?: Action;
  input?: string;
  loading?: boolean;
  locked?: boolean;
} = {}) {
  const callbacks = {
    onActionChange: vi.fn(),
    onSubmit: vi.fn(),
    onContinue: vi.fn(),
    onRetry: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
  };
  const state = {
    action: initialAction,
    input: initialInput,
    setInput: (() => {}) as Dispatch<SetStateAction<string>>,
  };

  function Harness() {
    const [action, setAction] = useState(initialAction);
    const [input, setInput] = useState(initialInput);
    Object.assign(state, { action, input, setInput });
    return (
      <PlayInputControls
        action={action}
        setAction={(next) => {
          callbacks.onActionChange(next);
          setAction(next);
        }}
        input={input}
        setInput={setInput}
        onSubmit={callbacks.onSubmit}
        loading={loading}
        saving={false}
        locked={locked}
        onContinue={callbacks.onContinue}
        onRetry={callbacks.onRetry}
        onUndo={callbacks.onUndo}
        onRedo={callbacks.onRedo}
      />
    );
  }

  act(() => root.render(<Harness />));

  return {
    ...callbacks,
    get action() {
      return state.action;
    },
    get input() {
      return state.input;
    },
    type: (value: string) => act(() => state.setInput(value)),
  };
}

const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

const textarea = () =>
  container.querySelector<HTMLTextAreaElement>(
    "textarea[data-composer-input]",
  )!;

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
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

function hint(control: HTMLElement) {
  act(() => control.focus());
  return document.querySelector('[role="tooltip"]')?.textContent;
}

describe("PlayInputControls when locked", () => {
  it("disables sending and history while keeping the input editable", () => {
    const composer = renderComposer({ input: "Draft action", locked: true });

    expect(button("Submit action")?.disabled).toBe(true);
    expect(button("Undo")?.disabled).toBe(true);
    expect(button("Retry")?.disabled).toBe(true);
    expect(button("Redo")?.disabled).toBe(true);
    expect(textarea().disabled).toBe(false);
    expect(textarea().readOnly).toBe(false);

    press(textarea(), { key: "Enter" });
    press(globalThis, { key: "z", ctrlKey: true });
    press(globalThis, { key: "y", ctrlKey: true });
    press(globalThis, { key: "r", ctrlKey: true });

    expect(composer.onSubmit).not.toHaveBeenCalled();
    expect(composer.onContinue).not.toHaveBeenCalled();
    expect(composer.onUndo).not.toHaveBeenCalled();
    expect(composer.onRedo).not.toHaveBeenCalled();
    expect(composer.onRetry).not.toHaveBeenCalled();
  });
});

describe("PlayInputControls while transcribing", () => {
  beforeEach(() => {
    speech.status = "transcribing";
  });

  it("offers a way out of a transcription that is taking too long", () => {
    renderComposer();
    act(() => button("Cancel transcription")!.click());
    expect(speech.cancel).toHaveBeenCalledTimes(1);
  });

  it("counts as speech activity", () => {
    renderComposer();
    expect(usePlayActivityStore.getState().speech).toBe(1);
  });

  it("cancels the transcription with Escape", () => {
    renderComposer();
    press(globalThis, { key: "Escape" });
    expect(speech.cancel).toHaveBeenCalledTimes(1);
  });

  it("disables Undo, Retry and Redo on phones", () => {
    device.platform = "android";
    renderComposer();
    expect(button("Undo")?.disabled).toBe(true);
    expect(button("Retry")?.disabled).toBe(true);
    expect(button("Redo")?.disabled).toBe(true);
  });

  it("ignores composer shortcuts", () => {
    const composer = renderComposer();
    press(globalThis, { code: "Digit2", altKey: true });
    press(globalThis, { code: "KeyD", altKey: true });
    expect(composer.onActionChange).not.toHaveBeenCalled();
  });
});

describe("PlayInputControls keyboard shortcuts", () => {
  it("switches modes with Alt+1..4 and toggles Roll with Alt+D in the composer", () => {
    const composer = renderComposer();

    const speak = press(textarea(), { code: "Digit2", key: "2", altKey: true });
    expect(speak.defaultPrevented).toBe(true);
    expect(composer.action).toEqual({
      type: LogEntryMode.SAY,
      isRolling: false,
    });

    press(textarea(), { code: "KeyD", key: "d", altKey: true });
    expect(composer.action).toEqual({
      type: LogEntryMode.SAY,
      isRolling: true,
    });

    press(textarea(), { code: "Digit3", key: "3", altKey: true });
    expect(composer.action).toEqual({
      type: LogEntryMode.STORY,
      isRolling: false,
    });

    press(textarea(), { code: "Digit4", key: "4", altKey: true });
    expect(composer.action).toEqual({
      type: LogEntryMode.DIRECT,
      isRolling: false,
    });

    press(textarea(), { code: "Digit1", key: "1", altKey: true });
    expect(composer.action).toEqual(ACT);
  });

  it("matches physical keys, so Alt+D works on an Arabic layout", () => {
    const composer = renderComposer();
    press(textarea(), { code: "KeyD", key: "ي", altKey: true });
    expect(composer.action.isRolling).toBe(true);
  });

  it("works outside the composer and while it is locked", () => {
    const composer = renderComposer({ locked: true });

    press(globalThis, { code: "Digit4", key: "4", altKey: true });
    press(globalThis, { code: "KeyD", key: "d", altKey: true });

    expect(composer.action).toEqual({
      type: LogEntryMode.DIRECT,
      isRolling: true,
    });
  });

  it("does not toggle Roll in Story mode", () => {
    const composer = renderComposer({
      action: { type: LogEntryMode.STORY, isRolling: false },
    });
    const roll = press(textarea(), { code: "KeyD", key: "d", altKey: true });
    expect(roll.defaultPrevented).toBe(true);
    expect(composer.onActionChange).not.toHaveBeenCalled();
  });

  it("does not toggle Roll while generating, but still switches modes", () => {
    const composer = renderComposer({ loading: true });

    press(textarea(), { code: "KeyD", key: "d", altKey: true });
    expect(composer.onActionChange).not.toHaveBeenCalled();

    press(textarea(), { code: "Digit2", key: "2", altKey: true });
    expect(composer.action.type).toBe(LogEntryMode.SAY);
  });

  it("ignores Control+digit off macOS", () => {
    const composer = renderComposer();
    const event = press(textarea(), {
      code: "Digit2",
      key: "2",
      ctrlKey: true,
    });
    expect(event.defaultPrevented).toBe(false);
    expect(composer.onActionChange).not.toHaveBeenCalled();
  });

  it.each([
    ["AltGr", { ctrlKey: true }],
    ["Meta", { metaKey: true }],
    ["Shift", { shiftKey: true }],
  ])("ignores Alt combined with %s", (_name, modifiers) => {
    const composer = renderComposer();
    const event = press(textarea(), {
      code: "Digit2",
      altKey: true,
      ...modifiers,
    });
    expect(event.defaultPrevented).toBe(false);
    expect(composer.onActionChange).not.toHaveBeenCalled();
  });

  it("swallows auto-repeat without switching", () => {
    const composer = renderComposer();
    const event = press(textarea(), {
      code: "Digit2",
      altKey: true,
      repeat: true,
    });
    expect(event.defaultPrevented).toBe(true);
    expect(composer.onActionChange).not.toHaveBeenCalled();
  });

  it("ignores shortcuts while a dialog is open", () => {
    const composer = renderComposer();
    document.body
      .appendChild(document.createElement("div"))
      .setAttribute("role", "dialog");

    press(globalThis, { code: "Digit2", altKey: true });
    press(globalThis, { code: "KeyD", altKey: true });

    expect(composer.onActionChange).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an input",
      () => document.body.appendChild(document.createElement("input")),
    ],
    [
      "another textarea",
      () => document.body.appendChild(document.createElement("textarea")),
    ],
    [
      "rich text",
      () => {
        const editor = document.body.appendChild(document.createElement("div"));
        editor.setAttribute("contenteditable", "true");
        return editor.appendChild(document.createElement("p"));
      },
    ],
  ])("ignores shortcuts typed into %s", (_name, createField) => {
    const composer = renderComposer();
    const field = createField();

    press(field, { code: "Digit2", altKey: true });
    press(field, { code: "KeyD", altKey: true });

    expect(composer.onActionChange).not.toHaveBeenCalled();
  });

  it("still switches modes from a checkbox", () => {
    const composer = renderComposer();
    const checkbox = document.body.appendChild(document.createElement("input"));
    checkbox.type = "checkbox";

    press(checkbox, { code: "Digit2", altKey: true });

    expect(composer.action.type).toBe(LogEntryMode.SAY);
  });

  it("names the Alt shortcuts in hints and aria-keyshortcuts", () => {
    renderComposer();

    expect(
      ["Act", "Speak", "Story", "Direct", "Roll a dice"].map((label) =>
        button(label)?.getAttribute("aria-keyshortcuts"),
      ),
    ).toEqual(["Alt+1", "Alt+2", "Alt+3", "Alt+4", "Alt+D"]);
    expect(hint(button("Act")!)).toBe("ActAlt+1");
  });
});

describe("PlayInputControls on macOS", () => {
  beforeEach(() => {
    device.platform = "macos";
  });

  it("switches modes with Control+digit and toggles Roll with Control+D", () => {
    const composer = renderComposer();

    const speak = press(textarea(), {
      code: "Digit2",
      key: "2",
      ctrlKey: true,
    });
    expect(speak.defaultPrevented).toBe(true);
    expect(composer.action).toEqual({
      type: LogEntryMode.SAY,
      isRolling: false,
    });

    press(textarea(), { code: "KeyD", key: "d", ctrlKey: true });
    expect(composer.action).toEqual({
      type: LogEntryMode.SAY,
      isRolling: true,
    });
  });

  it("leaves Option+digit to type characters", () => {
    const composer = renderComposer();
    const event = press(textarea(), { code: "Digit3", key: "#", altKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(composer.onActionChange).not.toHaveBeenCalled();
  });

  it("names the Control shortcuts in hints and aria-keyshortcuts", () => {
    renderComposer();

    expect(button("Act")?.getAttribute("aria-keyshortcuts")).toBe("Control+1");
    expect(button("Roll a dice")?.getAttribute("aria-keyshortcuts")).toBe(
      "Control+D",
    );
    expect(hint(button("Act")!)).toBe("Act⌃1");
  });
});

describe("PlayInputControls Ideas", () => {
  const ideas: SparkIdea[] = [
    { mode: LogEntryMode.DO, text: "Pick up the note" },
    { mode: LogEntryMode.SAY, text: "Who's out there?" },
    { mode: LogEntryMode.DO, text: "Blow out the lantern" },
  ];
  const firstPassage = {
    id: "gm-1",
    role: LogEntryRole.GM,
    text: "The lantern flickers.",
  };
  const secondPassage = {
    id: "gm-2",
    role: LogEntryRole.GM,
    text: "A door opens.",
  };

  beforeEach(() => {
    sparkMock.mockReset();
    useTaleStore.setState({ id: "tale-1", log: [firstPassage] });
    const { modelRoles } = useSettingsStore.getInitialState();
    useSettingsStore.setState({
      modelRoles: {
        ...modelRoles,
        utility: {
          ...modelRoles.utility,
          apiType: ApiType.OPENAI,
          activePreset: ApiPreset.GENERIC,
          baseUrl: "https://example.test/v1",
          apiKey: "",
          model: { id: "helper-model", name: "Helper" },
        },
      },
    });
  });

  const ideasButton = () => button("Ideas");
  const list = () => container.querySelector("[data-spark-ideas]");
  const rows = () => [
    ...container.querySelectorAll<HTMLButtonElement>("[data-spark-idea]"),
  ];
  const highlighted = () =>
    rows().find((row) => row.hasAttribute("data-highlighted"))?.textContent ??
    null;
  const isLoading = () => list()?.querySelector('[role="status"]') != null;
  const click = (element: HTMLElement) => act(() => element.click());
  const setLog = (...log: (typeof firstPassage)[]) =>
    act(() => useTaleStore.setState({ log }));

  async function settle() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  function holdRequestsUntilAborted() {
    const signals: AbortSignal[] = [];
    sparkMock.mockImplementation((_previous, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    });
    return signals;
  }

  it("offers Ideas with a Utility model, only while the composer is empty", () => {
    const composer = renderComposer();
    expect(ideasButton()?.disabled).toBe(false);

    composer.type("Open the door");
    expect(ideasButton()?.disabled).toBe(true);

    composer.type("");
    expect(ideasButton()?.disabled).toBe(false);

    act(() =>
      useSettingsStore.setState({
        modelRoles: useSettingsStore.getInitialState().modelRoles,
      }),
    );
    expect(ideasButton()).toBeNull();
  });

  it("fills the input and mode from a picked idea without sending, and reopens without asking again", async () => {
    sparkMock.mockResolvedValue(ideas);
    const composer = renderComposer();

    click(ideasButton()!);
    expect(isLoading()).toBe(true);
    await settle();
    expect(rows().map((row) => row.textContent)).toEqual(
      ideas.map((idea) => idea.text),
    );

    click(rows()[1]);
    expect(composer.action.type).toBe(LogEntryMode.SAY);
    expect(composer.input).toBe("Who's out there?");
    expect(list()).toBeNull();
    expect(composer.onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea());

    composer.type("");
    click(ideasButton()!);
    expect(rows()).toHaveLength(3);
    expect(sparkMock).toHaveBeenCalledTimes(1);
    expect(sparkMock).toHaveBeenCalledWith([], expect.any(AbortSignal));
  });

  it("asks for different ideas with More ideas, and again after an error", async () => {
    sparkMock
      .mockResolvedValueOnce(ideas)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([{ mode: LogEntryMode.DO, text: "Run" }]);
    renderComposer();
    const moreIdeas = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-spark-ideas] button[aria-label="More ideas"]',
      )!;

    click(ideasButton()!);
    await settle();
    click(moreIdeas());
    await settle();
    expect(sparkMock).toHaveBeenLastCalledWith(ideas, expect.any(AbortSignal));
    expect(list()?.textContent).toContain("Couldn't get ideas.");

    click(moreIdeas());
    await settle();
    expect(sparkMock).toHaveBeenLastCalledWith(ideas, expect.any(AbortSignal));
    expect(rows().map((row) => row.textContent)).toEqual(["Run"]);
  });

  it("drops the ideas once the story moves on, and asks afresh", async () => {
    sparkMock.mockResolvedValue(ideas);
    renderComposer();

    click(ideasButton()!);
    await settle();
    setLog(firstPassage, secondPassage);
    expect(list()).toBeNull();

    click(ideasButton()!);
    expect(sparkMock).toHaveBeenCalledTimes(2);
  });

  it("shows a moment's ideas again when the story returns to it", async () => {
    sparkMock.mockResolvedValue(ideas);
    renderComposer();

    click(ideasButton()!);
    await settle();
    setLog(firstPassage, secondPassage);
    setLog(firstPassage);

    expect(rows().map((row) => row.textContent)).toEqual(
      ideas.map((idea) => idea.text),
    );
    expect(sparkMock).toHaveBeenCalledTimes(1);
  });

  it("is not left loading when the story returns to a moment it was asking about", async () => {
    const signals = holdRequestsUntilAborted();
    renderComposer();

    click(ideasButton()!);
    expect(isLoading()).toBe(true);
    setLog(firstPassage, secondPassage);
    await settle();
    expect(signals[0].aborted).toBe(true);
    setLog(firstPassage);

    expect(list()).toBeNull();
    expect(ideasButton()?.getAttribute("aria-expanded")).toBe("false");

    click(ideasButton()!);
    expect(sparkMock).toHaveBeenCalledTimes(2);
    expect(isLoading()).toBe(true);
  });

  it("picks with the arrow keys and Enter, and closes with Escape", async () => {
    sparkMock.mockResolvedValue(ideas);
    const composer = renderComposer();

    click(ideasButton()!);
    await settle();
    press(textarea(), { key: "ArrowUp" });
    expect(highlighted()).toBe("Blow out the lantern");
    press(textarea(), { key: "ArrowUp" });
    expect(highlighted()).toBe("Who's out there?");
    press(textarea(), { key: "Enter" });
    expect(composer.input).toBe("Who's out there?");
    expect(composer.onSubmit).not.toHaveBeenCalled();

    composer.type("");
    click(ideasButton()!);
    press(textarea(), { key: "Escape" });
    expect(list()).toBeNull();
  });

  it("moves the highlight down with ArrowDown, back to the input after the last idea", async () => {
    sparkMock.mockResolvedValue(ideas);
    renderComposer();

    click(ideasButton()!);
    await settle();
    press(textarea(), { key: "ArrowDown" });
    expect(highlighted()).toBeNull();

    press(textarea(), { key: "ArrowUp" });
    press(textarea(), { key: "ArrowUp" });
    press(textarea(), { key: "ArrowDown" });
    expect(highlighted()).toBe("Blow out the lantern");

    press(textarea(), { key: "ArrowDown" });
    expect(highlighted()).toBeNull();
  });

  it("submits as usual on Enter with nothing highlighted", async () => {
    sparkMock.mockResolvedValue(ideas);
    const composer = renderComposer();

    click(ideasButton()!);
    await settle();
    press(textarea(), { key: "Enter" });

    expect(composer.onSubmit).toHaveBeenCalledTimes(1);
    expect(composer.input).toBe("");
    expect(composer.action).toEqual(ACT);
  });

  it("closes with Android's back button", async () => {
    sparkMock.mockResolvedValue(ideas);
    renderComposer();

    click(ideasButton()!);
    await settle();
    const back = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    });
    act(() => {
      document.body.dispatchEvent(back);
    });

    expect(list()).toBeNull();
    expect(back.defaultPrevented).toBe(true);
  });

  it("leaves Escape to an open popover", async () => {
    sparkMock.mockResolvedValue(ideas);
    renderComposer();

    click(ideasButton()!);
    await settle();
    document.body
      .appendChild(document.createElement("div"))
      .setAttribute("data-radix-popper-content-wrapper", "");
    press(textarea(), { key: "Escape" });

    expect(list()).not.toBeNull();
  });

  it("cancels a pending request when the player starts typing", () => {
    const signals = holdRequestsUntilAborted();
    const composer = renderComposer();

    click(ideasButton()!);
    expect(signals[0].aborted).toBe(false);
    composer.type("Wait");
    expect(signals[0].aborted).toBe(true);
    expect(list()).toBeNull();
  });
});
