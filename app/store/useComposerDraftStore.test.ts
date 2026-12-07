import { beforeEach, describe, expect, it, vi } from "vitest";
import { LogEntryMode } from "@/types/log.type";
import {
  COMPOSER_DRAFT_KEY_PREFIX,
  MAX_COMPOSER_DRAFTS,
  getComposerDraft,
  useComposerDraftStore,
} from "./useComposerDraftStore";

describe("composer draft store", () => {
  beforeEach(() => {
    localStorage.clear();
    useComposerDraftStore.getState().resetDrafts();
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
    expect(
      localStorage.getItem(`${COMPOSER_DRAFT_KEY_PREFIX}tale-a`),
    ).not.toBeNull();
    expect(
      localStorage.getItem(`${COMPOSER_DRAFT_KEY_PREFIX}tale-b`),
    ).not.toBeNull();
  });

  it("prunes a draft when returned to the default empty state", () => {
    const store = useComposerDraftStore.getState();

    store.setDraftText("tale-a", "Hello");
    expect("tale-a" in useComposerDraftStore.getState().drafts).toBe(true);

    store.setDraftText("tale-a", "");
    expect("tale-a" in useComposerDraftStore.getState().drafts).toBe(false);
    expect(
      localStorage.getItem(`${COMPOSER_DRAFT_KEY_PREFIX}tale-a`),
    ).toBeNull();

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

  it("ignores empty tale IDs, handles prototype keys safely, and clears individual drafts", () => {
    const store = useComposerDraftStore.getState();

    store.setDraftText("", "orphan");
    store.setDraftAction("", { type: LogEntryMode.SAY, isRolling: true });
    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(
      getComposerDraft(useComposerDraftStore.getState().drafts, "constructor"),
    ).toMatchObject({
      text: "",
      action: { type: LogEntryMode.DO, isRolling: false },
    });

    store.setDraftText("tale-a", "Draft A");
    store.setDraftText("tale-b", "Draft B");
    store.clearDraft("tale-a");

    expect(useComposerDraftStore.getState().drafts["tale-a"]).toBeUndefined();
    expect(
      localStorage.getItem(`${COMPOSER_DRAFT_KEY_PREFIX}tale-a`),
    ).toBeNull();
    expect(useComposerDraftStore.getState().drafts["tale-b"]?.text).toBe(
      "Draft B",
    );
  });

  it("evicts the least recently updated drafts beyond the limit", () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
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
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("sanitizes corrupted entries and preserves pending submissions for reconciliation", () => {
    localStorage.setItem(
      `${COMPOSER_DRAFT_KEY_PREFIX}empty`,
      JSON.stringify({ text: "", action: { type: "do", isRolling: false } }),
    );
    localStorage.setItem(
      `${COMPOSER_DRAFT_KEY_PREFIX}storyWithRoll`,
      JSON.stringify({
        text: "Narration",
        action: { type: "story", isRolling: true },
        updatedAt: Date.now() + 999_999,
      }),
    );
    localStorage.setItem(
      `${COMPOSER_DRAFT_KEY_PREFIX}unknownMode`,
      JSON.stringify({
        text: "Still keep text",
        action: { type: "continue", isRolling: true },
        updatedAt: 100,
      }),
    );
    localStorage.setItem(
      `${COMPOSER_DRAFT_KEY_PREFIX}crashedSubmit`,
      JSON.stringify({
        text: "",
        action: { type: "say", isRolling: false },
        updatedAt: 200,
        pending: {
          id: "sub-1",
          text: "Hold the gate!",
          action: { type: "say", isRolling: true },
        },
      }),
    );
    localStorage.setItem(
      `${COMPOSER_DRAFT_KEY_PREFIX}corrupted`,
      "not-valid-json{",
    );

    useComposerDraftStore.getState().hydrateDrafts();
    const drafts = useComposerDraftStore.getState().drafts;

    expect(Object.keys(drafts).sort()).toEqual([
      "crashedSubmit",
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
    expect(drafts.crashedSubmit).toMatchObject({
      text: "",
      action: { type: LogEntryMode.SAY, isRolling: false },
      pending: {
        id: "sub-1",
        text: "Hold the gate!",
        action: { type: LogEntryMode.SAY, isRolling: true },
      },
    });
  });

  it("isolates storage quota errors so other tales still persist and clear", () => {
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const originalSetItem = Storage.prototype.setItem;
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === `${COMPOSER_DRAFT_KEY_PREFIX}tale-big`) {
          throw new Error("QuotaExceededError");
        }
        return originalSetItem.call(this, key, value);
      });

    try {
      const store = useComposerDraftStore.getState();
      store.setDraftText("tale-clear", "Will be deleted");
      expect(() =>
        store.setDraftText("tale-big", "Too large for storage"),
      ).not.toThrow();
      store.setDraftText("tale-ok", "Still persists");
      store.clearDraft("tale-clear");

      expect(useComposerDraftStore.getState().drafts["tale-big"]?.text).toBe(
        "Too large for storage",
      );
      expect(warnSpy).toHaveBeenCalledTimes(1);

      useComposerDraftStore.getState().hydrateDrafts();
      expect(useComposerDraftStore.getState().drafts["tale-ok"]?.text).toBe(
        "Still persists",
      );
      expect(
        useComposerDraftStore.getState().drafts["tale-clear"],
      ).toBeUndefined();
    } finally {
      setItemSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
