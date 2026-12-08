import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce(
        (text, part, index) => `${text}${part}${values[index] ?? ""}`,
        "",
      ),
  }),
}));
vi.mock("@/hooks/useIsMobile", () => ({
  useIsMobile: () => ({ isMobilePlatform: false }),
}));
vi.mock("@/lib/reveal-passage", () => ({ clearPassageHighlight: vi.fn() }));
vi.mock("@/services/tale-search", () => ({
  TALE_SEARCH_LIMIT: 500,
  searchTale: vi.fn(),
  goToLogEntry: vi.fn(),
}));
vi.mock("@/prompts", () => ({ getActiveStorytellerPrompt: () => "" }));

import { clearPassageHighlight } from "@/lib/reveal-passage";
import { goToLogEntry, searchTale } from "@/services/tale-search";
import { useTaleSearchStore } from "@/store/useTaleSearchStore";
import { TaleSearchBar } from "./tale-search-bar";

const matches = [
  { index: 50, entryId: "c" },
  { index: 30, entryId: "b" },
  { index: 10, entryId: "a" },
];

describe("TaleSearchBar", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(async () => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(searchTale).mockResolvedValue(matches);
    vi.mocked(goToLogEntry).mockResolvedValue(true);
    useTaleSearchStore.setState({ open: false, focusRequest: 0 });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<TaleSearchBar />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const input = () =>
    container.querySelector<HTMLInputElement>(
      'input[aria-label="Search the story"]',
    );
  const status = () =>
    container.querySelector("[aria-live]")?.textContent ?? null;
  const press = (key: string, init: KeyboardEventInit = {}) =>
    act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
      );
    });
  const openWithShortcut = () =>
    press("f", { code: "KeyF", ctrlKey: true, cancelable: true });

  async function search(text: string) {
    await act(async () => {
      const field = input()!;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
  }

  it("opens on Ctrl+F with the search field focused", async () => {
    expect(input()).toBeNull();
    await openWithShortcut();
    expect(document.activeElement).toBe(input());
  });

  it("leaves Ctrl+F alone while a dialog is open", async () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    await openWithShortcut();
    expect(input()).toBeNull();
  });

  it("jumps to the newest match, then steps older with Enter and newer with Shift+Enter", async () => {
    await openWithShortcut();
    await search(" albatross ");

    expect(searchTale).toHaveBeenCalledExactlyOnceWith("albatross");
    expect(status()).toBe("1/3");
    expect(goToLogEntry).toHaveBeenLastCalledWith(matches[0], {
      highlight: "albatross",
    });

    await press("Enter");
    expect(status()).toBe("2/3");
    expect(goToLogEntry).toHaveBeenLastCalledWith(matches[1], {
      highlight: "albatross",
    });

    await press("Enter", { shiftKey: true });
    await press("Enter", { shiftKey: true });
    expect(status()).toBe("3/3");
    expect(goToLogEntry).toHaveBeenLastCalledWith(matches[2], {
      highlight: "albatross",
    });
  });

  it("waits for two characters and says when nothing matches", async () => {
    await openWithShortcut();
    await search("a");
    expect(searchTale).not.toHaveBeenCalled();
    expect(status()).toBe("");

    vi.mocked(searchTale).mockResolvedValueOnce([]);
    await search("zz");
    expect(status()).toBe("No matches");
    expect(goToLogEntry).not.toHaveBeenCalled();
  });

  it("closes on Escape and clears the marked text", async () => {
    await openWithShortcut();
    await search("albatross");
    vi.mocked(clearPassageHighlight).mockClear();

    await press("Escape");

    expect(input()).toBeNull();
    expect(useTaleSearchStore.getState().open).toBe(false);
    expect(clearPassageHighlight).toHaveBeenCalled();
  });
});
