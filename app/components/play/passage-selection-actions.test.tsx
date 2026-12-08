import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  copy: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray) => parts.join(""),
  }),
}));
vi.mock("@/hooks/useIsMobile", () => ({
  useIsMobile: () => ({ isMobilePlatform: false }),
}));
vi.mock("@/lib/clipboard", () => ({ copyTextToClipboard: mocks.copy }));
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

const { PassageSelectionActions } = await import("./passage-selection-actions");
const { useAssistantStore } = await import("@/store/useAssistantStore");
const { useStoryCardRequestStore } = await import(
  "@/store/useStoryCardRequestStore"
);
const { useStoryPanelStore } = await import("@/store/useStoryPanelStore");

describe("PassageSelectionActions", () => {
  let root: Root;
  let container: HTMLDivElement;

  const pill = () =>
    document.querySelector<HTMLElement>("[data-selection-actions]");
  const button = (label: string) =>
    [...(pill()?.querySelectorAll("button") ?? [])].find(
      (item) => item.textContent === label,
    );
  const selectText = async (start: number, end: number) => {
    const text = container.querySelector("p")!.firstChild!;
    await act(async () => {
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, end);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      document.dispatchEvent(new Event("pointerup", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  };

  beforeEach(async () => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    Range.prototype.getBoundingClientRect = () => new DOMRect(100, 200, 80, 20);
    useStoryPanelStore.setState({ open: false, tab: "story" });
    useStoryCardRequestStore.getState().clear();
    useAssistantStore.getState().setDraft("");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    function Log() {
      const ref = useRef<HTMLDivElement>(null);
      return (
        <div ref={ref}>
          <p>A woman with a silver umbrella waits by the door.</p>
          <PassageSelectionActions containerRef={ref} />
        </div>
      );
    }
    await act(async () => root.render(<Log />));
  });

  afterEach(async () => {
    window.getSelection()?.removeAllRanges();
    await act(async () => root.unmount());
    container.remove();
  });

  it("shows actions once a selection settles", async () => {
    expect(pill()).toBeNull();

    await selectText(15, 30);

    expect(
      [...pill()!.querySelectorAll("button")].map((b) => b.textContent),
    ).toEqual(["Copy", "Story Card", "Ask Hakawati"]);
  });

  it("opens a Story Card for the selection", async () => {
    await selectText(15, 30);

    await act(async () => button("Story Card")!.click());

    expect(useStoryCardRequestStore.getState().title).toBe("silver umbrella");
    expect(useStoryPanelStore.getState()).toMatchObject({
      open: true,
      tab: "cards",
    });
    expect(pill()).toBeNull();
  });

  it("asks Hakawati with the selection quoted", async () => {
    await selectText(0, 7);

    await act(async () => button("Ask Hakawati")!.click());

    expect(useAssistantStore.getState().draft).toBe("> A woman\n\n");
    expect(useAssistantStore.getState().focusComposer).toBe(true);
    expect(useStoryPanelStore.getState()).toMatchObject({
      open: true,
      tab: "hakawati",
    });
  });

  it("copies the selection", async () => {
    mocks.copy.mockResolvedValue(undefined);
    await selectText(15, 30);

    await act(async () => button("Copy")!.click());

    expect(mocks.copy).toHaveBeenCalledWith("silver umbrella");
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Copied");
  });
});
