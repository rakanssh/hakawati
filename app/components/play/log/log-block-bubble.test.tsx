import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { LogEntryRole, type LogEntry } from "@/types/log.type";
import { LogBlockBubble } from "./log-block-bubble";

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray) => parts.join(""),
  }),
}));

function renderBlock(
  entries: LogEntry[],
  props: Partial<Parameters<typeof LogBlockBubble>[0]> = {},
) {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <LogBlockBubble
      block={{ role: LogEntryRole.GM, chainId: "chain-1", entries }}
      {...props}
    />,
  );
  return container;
}

const gm = (entry: Partial<LogEntry> & { id: string }): LogEntry => ({
  role: LogEntryRole.GM,
  text: "",
  chainId: "chain-1",
  ...entry,
});

describe("LogBlockBubble", () => {
  it("shows why a reply failed beside the story, where touch screens can read it", () => {
    const container = renderBlock([
      gm({
        id: "gm-1",
        text: "The door creaks",
        error: "The connection ended before the response finished.",
      }),
    ]);

    expect(container.querySelector("[data-log-error]")?.textContent).toBe(
      "The connection ended before the response finished.",
    );
    expect(container.querySelector("[data-log-story]")?.textContent).toBe(
      "The door creaks",
    );
  });

  it("names the failure when an older save kept no reason", () => {
    const container = renderBlock([gm({ id: "gm-1", error: {} })]);

    expect(container.querySelector("[data-log-error]")?.textContent).toBe(
      "Request failed",
    );
  });

  it("drops the reason once the story continues past the failed reply", () => {
    const container = renderBlock([
      gm({ id: "gm-1", text: "The door", error: "Request failed (502)" }),
      gm({ id: "gm-2", text: " opens." }),
    ]);

    expect(container.querySelector("[data-log-error]")).toBeNull();
  });

  it("says when a stat or item change failed", () => {
    const container = renderBlock([
      gm({ id: "gm-1", text: "A trap springs.", isActionError: true }),
      gm({ id: "gm-2", text: " You run." }),
    ]);

    expect(container.querySelector("[data-log-error]")?.textContent).toBe(
      "A stat or item change failed",
    );
  });

  it("renders the passage takes switcher and steer pill in the footer when provided", () => {
    const container = renderBlock([gm({ id: "gm-2", text: "Second take." })], {
      passageTakes: {
        index: 1,
        count: 3,
        onPrev: vi.fn(),
        onNext: vi.fn(),
      },
      steerRetry: {
        onSteer: vi.fn(),
      },
    });

    expect(
      container.querySelector("[data-passage-takes-count]")?.textContent,
    ).toBe("2 / 3");
    expect(
      container.querySelector('button[aria-label="Previous take"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="Next take"]'),
    ).not.toBeNull();
    expect(container.querySelector("[data-passage-steer]")).not.toBeNull();
    expect(container.querySelector("[data-take-guidance]")).toBeNull();
  });

  it("marks a steered take with its writing guidance", () => {
    const container = renderBlock([gm({ id: "gm-2", text: "Second take." })], {
      passageTakes: {
        index: 1,
        count: 2,
        note: "Raise the stakes",
        onPrev: vi.fn(),
        onNext: vi.fn(),
      },
    });

    expect(
      container.querySelector(
        '[data-passage-takes] [data-take-guidance][aria-label="Writing guidance"]',
      ),
    ).not.toBeNull();
  });
});
