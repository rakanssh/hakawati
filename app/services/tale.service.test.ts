import { beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerDraftStore } from "@/store/useComposerDraftStore";

const mocks = vi.hoisted(() => ({
  deleteTale: vi.fn(),
  keepOpenChat: vi.fn(),
}));

vi.mock("@/repositories/tale.repository", () => ({
  appendTurn: vi.fn(),
  createTale: vi.fn(),
  replaceLogEntryInTurn: vi.fn(),
  replaceTurnContainingEntries: vi.fn(),
  trimLogToEntryCount: vi.fn(),
  updateLogEntry: vi.fn(),
  updateTaleCurrentData: vi.fn(),
  getTale: vi.fn(),
  getTalePlayLoad: vi.fn(),
  getTales: vi.fn(),
  deleteTale: mocks.deleteTale,
  linkTaleToScenario: vi.fn(),
}));

vi.mock("@/services/scenario.service", () => ({
  saveScenario: vi.fn(),
}));

vi.mock("@/services/assistant/threads", () => ({
  keepOpenChat: mocks.keepOpenChat,
}));

import { deleteTaleById } from "./tale.service";

describe("deleteTaleById", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.removeItem("composer-drafts");
    useComposerDraftStore.getState().resetDrafts();
    mocks.keepOpenChat.mockResolvedValue(undefined);
    mocks.deleteTale.mockResolvedValue(undefined);
  });

  it("clears the deleted tale composer draft after deleting the tale", async () => {
    useComposerDraftStore.getState().setDraftText("tale-a", "Unsent A");
    useComposerDraftStore.getState().setDraftText("tale-b", "Unsent B");

    await deleteTaleById("tale-a");

    expect(mocks.keepOpenChat).toHaveBeenCalledWith("tale-a");
    expect(mocks.deleteTale).toHaveBeenCalledWith("tale-a");
    expect(useComposerDraftStore.getState().drafts["tale-a"]).toBeUndefined();
    expect(useComposerDraftStore.getState().drafts["tale-b"]?.text).toBe(
      "Unsent B",
    );
  });

  it("keeps the composer draft when deleting the tale fails", async () => {
    useComposerDraftStore.getState().setDraftText("tale-a", "Unsent A");
    mocks.deleteTale.mockRejectedValueOnce(new Error("DB error"));

    await expect(deleteTaleById("tale-a")).rejects.toThrow("DB error");
    expect(useComposerDraftStore.getState().drafts["tale-a"]?.text).toBe(
      "Unsent A",
    );
  });
});
