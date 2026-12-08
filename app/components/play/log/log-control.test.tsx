import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetryControl, useLogControlShortcuts } from "./log-control";

vi.mock("@lingui/core/macro", () => ({
  msg: (parts: TemplateStringsArray) => parts.join(""),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray) => parts.join(""),
  }),
}));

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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function renderControls({ loading = false } = {}) {
  const callbacks = {
    onRetry: vi.fn(),
    onStop: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
  };

  function Controls() {
    const [steerOpen, setSteerOpen] = useState(false);
    useLogControlShortcuts({
      handleUndo: callbacks.onUndo,
      handleRedo: callbacks.onRedo,
      handleRetry: callbacks.onRetry,
      onOpenSteerRetry: () => setSteerOpen(true),
      handleStop: callbacks.onStop,
      loading,
    });
    return (
      <RetryControl
        handleRetry={callbacks.onRetry}
        loading={loading}
        showLabel
        steerOpen={steerOpen}
        onSteerOpenChange={setSteerOpen}
      />
    );
  }

  act(() => root.render(<Controls />));
  return callbacks;
}

const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

const steerPopover = () => document.querySelector("[data-steer-retry-popover]");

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

function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("RetryControl", () => {
  it("retries with one click", () => {
    const { onRetry } = renderControls();
    act(() => button("Retry").click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenLastCalledWith();
  });

  it("names its shortcut in the tooltip", () => {
    renderControls();
    act(() => button("Retry").focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      "RetryCtrl+R",
    );
  });

  it("opens and closes the steer popover from its split trigger", () => {
    renderControls();
    const toggleSteer = () =>
      act(() => {
        const trigger = button("Steer retry");
        trigger.dispatchEvent(
          new Event("pointerdown", { bubbles: true, cancelable: true }),
        );
        trigger.click();
      });

    toggleSteer();
    expect(steerPopover()).not.toBeNull();
    toggleSteer();
    expect(steerPopover()).toBeNull();
  });

  it("steers a retry opened with Ctrl+Shift+R", () => {
    const { onRetry } = renderControls();

    const shortcut = press(globalThis, {
      code: "KeyR",
      key: "R",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(shortcut.defaultPrevented).toBe(true);

    typeInto(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Writing guidance"]',
      )!,
      "Focus on the guard's reaction",
    );
    act(() => button("Retry with guidance").click());

    expect(onRetry).toHaveBeenLastCalledWith("Focus on the guard's reaction");
    expect(steerPopover()).toBeNull();
  });
});

describe("useLogControlShortcuts", () => {
  it("undoes, redoes and retries from the keyboard", () => {
    const { onUndo, onRedo, onRetry } = renderControls();

    press(document.body, { key: "z", ctrlKey: true });
    press(document.body, { key: "y", ctrlKey: true });
    press(document.body, { code: "KeyR", key: "r", ctrlKey: true });

    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onRedo).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("leaves Undo to rich text being edited", () => {
    const { onUndo } = renderControls();
    const editor = document.body.appendChild(document.createElement("div"));
    editor.setAttribute("contenteditable", "true");

    press(editor.appendChild(document.createElement("p")), {
      key: "z",
      ctrlKey: true,
    });

    expect(onUndo).not.toHaveBeenCalled();
  });

  it("still undoes from a checkbox", () => {
    const { onUndo } = renderControls();
    const checkbox = document.body.appendChild(document.createElement("input"));
    checkbox.type = "checkbox";

    press(checkbox, { key: "z", ctrlKey: true });

    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("stops generation with Escape", () => {
    const { onStop } = renderControls({ loading: true });
    const escape = press(document.body, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(escape.defaultPrevented).toBe(true);
  });

  it.each([
    "data-tale-search",
    "data-spark-ideas",
    "data-radix-popper-content-wrapper",
  ])("leaves Escape to an open %s layer", (attribute) => {
    const { onStop } = renderControls({ loading: true });
    document.body
      .appendChild(document.createElement("div"))
      .setAttribute(attribute, "");

    const escape = press(document.body, { key: "Escape" });

    expect(onStop).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(false);
  });
});
