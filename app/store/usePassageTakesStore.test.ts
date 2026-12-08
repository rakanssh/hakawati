import { afterEach, describe, expect, it } from "vitest";
import { LogEntryRole, type LogEntry } from "@/types/log.type";
import {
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
