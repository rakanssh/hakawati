import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LogEntryMode } from "@/types/log.type";
import type { useSpeechRecorder } from "@/hooks/useSpeechRecorder";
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
