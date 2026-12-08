import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAssistantStore } from "@/store/useAssistantStore";
import { useStoryPanelStore } from "@/store/useStoryPanelStore";
import { NEW_SCENARIO_PATH } from "@/lib/routes";
import { useGenerateScenario } from "./useGenerateScenario";

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  navigate: vi.fn(),
  syncAssistantScope: vi.fn(),
  startNewAssistantChat: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/services/assistant/session", () => ({
  syncAssistantScope: mocks.syncAssistantScope,
  startNewAssistantChat: mocks.startNewAssistantChat,
}));

describe("useGenerateScenario", () => {
  beforeEach(() => {
    mocks.calls.length = 0;
    mocks.navigate.mockImplementation(async () => {
      mocks.calls.push("navigate");
    });
    mocks.syncAssistantScope.mockImplementation(async () => {
      mocks.calls.push("sync");
    });
    mocks.startNewAssistantChat.mockImplementation(() => {
      mocks.calls.push("new chat");
    });
    useStoryPanelStore.setState({ open: false, tab: "story" });
    useAssistantStore.getState().clearComposerFocus();
  });

  it("opens a new scenario with a fresh Hakawati chat ready to type in", async () => {
    let generate: (() => Promise<void>) | undefined;
    function Probe() {
      generate = useGenerateScenario();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));

    await generate?.();
    act(() => root.unmount());

    expect(mocks.navigate).toHaveBeenCalledWith({ to: NEW_SCENARIO_PATH });
    expect(mocks.syncAssistantScope).toHaveBeenCalledWith(null);
    expect(mocks.startNewAssistantChat).toHaveBeenCalledWith(NEW_SCENARIO_PATH);
    expect(mocks.calls).toEqual(["navigate", "sync", "new chat"]);
    expect(useStoryPanelStore.getState().open).toBe(true);
    expect(useAssistantStore.getState().focusComposer).toBe(true);
  });
});
