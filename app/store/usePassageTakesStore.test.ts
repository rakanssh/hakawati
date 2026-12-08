import { afterEach, describe, expect, it } from "vitest";
import { LogEntryRole, type LogEntry } from "@/types/log.type";
import {
  activeTakeNote,
  MAX_PASSAGE_TAKES,
  usePassageTakesStore,
} from "./usePassageTakesStore";

const take = (id: string): LogEntry => ({
  id,
  role: LogEntryRole.GM,
  text: id,
});

describe("passage takes", () => {
  afterEach(() => usePassageTakesStore.getState().clearTakes());

  it("shows the note of the active take only", () => {
    usePassageTakesStore.getState().setTakes({
      taleId: "tale",
      takes: [take("a"), take("b")],
      activeIndex: 1,
      notes: { b: "Darker" },
    });
    expect(activeTakeNote(usePassageTakesStore.getState().active)).toBe(
      "Darker",
    );
    usePassageTakesStore.getState().setActiveIndex(0);
    expect(
      activeTakeNote(usePassageTakesStore.getState().active),
    ).toBeUndefined();
    expect(activeTakeNote(null)).toBeUndefined();
  });

  it("drops notes for takes trimmed past the limit", () => {
    const takes = Array.from({ length: MAX_PASSAGE_TAKES + 1 }, (_, i) =>
      take(`t${i}`),
    );
    usePassageTakesStore.getState().setTakes({
      taleId: "tale",
      takes,
      activeIndex: MAX_PASSAGE_TAKES,
      notes: { t0: "Oldest", [`t${MAX_PASSAGE_TAKES}`]: "Newest" },
    });
    expect(usePassageTakesStore.getState().active?.notes).toEqual({
      [`t${MAX_PASSAGE_TAKES}`]: "Newest",
    });
  });
});
