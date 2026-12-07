import { beforeEach, describe, expect, it, vi } from "vitest";
import { LogEntryMode } from "@/types/log.type";
import {
  MAX_COMPOSER_DRAFTS,
  useComposerDraftStore,
} from "./useComposerDraftStore";

describe("composer draft store", () => {
  beforeEach(() => {
    localStorage.clear();
    useComposerDraftStore.setState({ drafts: {} });
  });

  it("keeps separate drafts per tale and supports functional updaters", () => {
    const store = useComposerDraftStore.getState();

    store.setDraftText("tale-a", "Open the gate");
    store.setDraftAction("tale-a", {
      type: LogEntryMode.SAY,
      isRolling: true,
    });
    store.setDraftText("tale-b", "Walk down the alley");
    store.setDraftText("tale-a", (prev) => `${prev} quietly`);

    expect(useComposerDraftStore.getState().drafts["tale-a"]).toMatchObject({
      text: "Open the gate quietly",
      action: { type: LogEntryMode.SAY, isRolling: true },
    });
    expect(useComposerDraftStore.getState().drafts["tale-b"]).toMatchObject({
      text: "Walk down the alley",
      action: { type: LogEntryMode.DO, isRolling: false },
    });
  });

  it("prunes a draft when returned to the default empty state", () => {
    const store = useComposerDraftStore.getState();

    store.setDraftText("tale-a", "Hello");
    expect("tale-a" in useComposerDraftStore.getState().drafts).toBe(true);

    store.setDraftText("tale-a", "");
    expect("tale-a" in useComposerDraftStore.getState().drafts).toBe(false);

    store.setDraftAction("tale-a", {
      type: LogEntryMode.DIRECT,
      isRolling: false,
    });
    expect("tale-a" in useComposerDraftStore.getState().drafts).toBe(true);

    store.setDraftAction("tale-a", {
      type: LogEntryMode.DO,
      isRolling: false,
    });
    expect("tale-a" in useComposerDraftStore.getState().drafts).toBe(false);
  });

  it("drops dice roll when switching to Story mode", () => {
    const store = useComposerDraftStore.getState();

    store.setDraftAction("tale-a", {
      type: LogEntryMode.STORY,
      isRolling: true,
    });

    expect(useComposerDraftStore.getState().drafts["tale-a"]?.action).toEqual({
      type: LogEntryMode.STORY,
      isRolling: false,
    });
  });

  it("ignores empty tale IDs and clears individual drafts", () => {
    const store = useComposerDraftStore.getState();

    store.setDraftText("", "orphan");
    store.setDraftAction("", { type: LogEntryMode.SAY, isRolling: true });
    expect(useComposerDraftStore.getState().drafts).toEqual({});

    store.setDraftText("tale-a", "Draft A");
    store.setDraftText("tale-b", "Draft B");
    store.clearDraft("tale-a");

    expect(useComposerDraftStore.getState().drafts["tale-a"]).toBeUndefined();
    expect(useComposerDraftStore.getState().drafts["tale-b"]?.text).toBe(
      "Draft B",
    );
  });

  it("evicts the least recently updated drafts beyond the limit", () => {
    const store = useComposerDraftStore.getState();

    for (let index = 0; index < MAX_COMPOSER_DRAFTS + 5; index += 1) {
      store.setDraftText(String(index), `Draft ${index}`);
    }

    const drafts = useComposerDraftStore.getState().drafts;
    expect(Object.keys(drafts)).toHaveLength(MAX_COMPOSER_DRAFTS);
    expect(drafts["0"]).toBeUndefined();
    expect(drafts["4"]).toBeUndefined();
    expect(drafts["5"]?.text).toBe("Draft 5");
    expect(drafts[String(MAX_COMPOSER_DRAFTS + 4)]?.text).toBe(
      `Draft ${MAX_COMPOSER_DRAFTS + 4}`,
    );

    // Touching an older entry keeps it ahead of newer untouched ones on next eviction.
    store.setDraftText("5", "Draft 5 updated");
    store.setDraftText("newest", "Fresh draft");

    const updatedDrafts = useComposerDraftStore.getState().drafts;
    expect(Object.keys(updatedDrafts)).toHaveLength(MAX_COMPOSER_DRAFTS);
    expect(updatedDrafts["5"]?.text).toBe("Draft 5 updated");
    expect(updatedDrafts["6"]).toBeUndefined();
    expect(updatedDrafts["newest"]?.text).toBe("Fresh draft");
  });

  it("sanitizes corrupted entries during persistence rehydration", async () => {
    localStorage.setItem(
      "composer-drafts",
      JSON.stringify({
        state: {
          drafts: {
            "": { text: "bad key", action: { type: "do", isRolling: false } },
            empty: { text: "", action: { type: "do", isRolling: false } },
            storyWithRoll: {
              text: "Narration",
              action: { type: "story", isRolling: true },
              updatedAt: Date.now() + 999_999,
            },
            unknownMode: {
              text: "Still keep text",
              action: { type: "continue", isRolling: true },
              updatedAt: 100,
            },
            corrupted: "not-an-object",
          },
        },
        version: 0,
      }),
    );

    await useComposerDraftStore.persist.rehydrate();
    const drafts = useComposerDraftStore.getState().drafts;

    expect(Object.keys(drafts).sort()).toEqual([
      "storyWithRoll",
      "unknownMode",
    ]);
    expect(drafts.storyWithRoll).toMatchObject({
      text: "Narration",
      action: { type: LogEntryMode.STORY, isRolling: false },
    });
    expect(drafts.storyWithRoll.updatedAt).toBeLessThanOrEqual(Date.now());
    expect(drafts.unknownMode).toMatchObject({
      text: "Still keep text",
      action: { type: LogEntryMode.DO, isRolling: true },
      updatedAt: 100,
    });
  });

  it("survives localStorage write errors without throwing", () => {
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });

    try {
      expect(() =>
        useComposerDraftStore
          .getState()
          .setDraftText("tale-a", "Unsaved if storage full"),
      ).not.toThrow();
      expect(useComposerDraftStore.getState().drafts["tale-a"]?.text).toBe(
        "Unsaved if storage full",
      );
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      setItemSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
