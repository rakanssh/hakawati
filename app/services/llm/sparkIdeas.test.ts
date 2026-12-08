import { beforeEach, describe, expect, it, vi } from "vitest";
import { SPARK_IDEAS_PROMPT } from "@/prompts/system";
import { ResponseMode } from "@/types/api.type";
import { LogEntryMode } from "@/types/log.type";
import {
  buildSparkRequest,
  generateSparkIdeas,
  parseSparkIdeas,
  SPARK_REQUEST,
} from "./sparkIdeas";

const { sendRoleChatMock, resolveModelRoleMock, buildContextMock } = vi.hoisted(
  () => ({
    sendRoleChatMock: vi.fn(),
    resolveModelRoleMock: vi.fn(),
    buildContextMock: vi.fn(),
  }),
);

vi.mock("@/services/llm", () => ({
  sendRoleChat: sendRoleChatMock,
  resolveModelRole: resolveModelRoleMock,
  lowerRoleReasoningEffort: vi.fn(),
}));

vi.mock("./contextBuilder", () => ({ buildContext: buildContextMock }));

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

describe("parseSparkIdeas", () => {
  it("reads Act and Speak ideas from fenced JSON", () => {
    const ideas = parseSparkIdeas(
      '```json\n{"ideas":[{"mode":"act","text":"Flash the lamp back"},{"mode":"Speak","text":"\\"Who is aboard?\\""}]}\n```',
    );
    expect(ideas).toEqual([
      { mode: LogEntryMode.DO, text: "Flash the lamp back" },
      { mode: LogEntryMode.SAY, text: "Who is aboard?" },
    ]);
  });

  it("drops other modes and blank text, and keeps at most three", () => {
    const ideas = parseSparkIdeas(
      JSON.stringify({
        ideas: [
          { mode: "story", text: "The sea parts" },
          { mode: "act", text: "   " },
          { mode: "act", text: "Climb  the\nladder" },
          { mode: "say", text: "Hello" },
          { mode: "do", text: "Run" },
          { mode: "act", text: "Hide" },
        ],
      }),
    );
    expect(ideas).toEqual([
      { mode: LogEntryMode.DO, text: "Climb the ladder" },
      { mode: LogEntryMode.SAY, text: "Hello" },
      { mode: LogEntryMode.DO, text: "Run" },
    ]);
  });

  it("rejects a reply without usable ideas", () => {
    expect(() =>
      parseSparkIdeas('{"ideas":[{"mode":"story","text":"x"}]}'),
    ).toThrow();
    expect(() => parseSparkIdeas("Try opening the door")).toThrow();
  });
});

describe("buildSparkRequest", () => {
  it("lists earlier ideas to avoid", () => {
    expect(buildSparkRequest([])).toBe(SPARK_REQUEST);
    expect(
      buildSparkRequest([
        { mode: LogEntryMode.DO, text: "Run" },
        { mode: LogEntryMode.SAY, text: "Hello" },
      ]),
    ).toBe(
      `${SPARK_REQUEST}\n\nSuggest different ones from these earlier ideas:\n- Run\n- Hello`,
    );
  });
});

describe("generateSparkIdeas", () => {
  beforeEach(() => {
    sendRoleChatMock.mockReset();
    buildContextMock.mockReset();
    resolveModelRoleMock.mockReturnValue({
      role: "utility",
      model: { id: "helper-model", name: "Helper" },
    });
    buildContextMock.mockResolvedValue({
      messages: [{ role: "system", content: SPARK_IDEAS_PROMPT }],
      promptBudget: 6000,
      usedTokens: 100,
    });
  });

  it("asks the Utility model with a small story context", async () => {
    sendRoleChatMock.mockResolvedValue({
      content: '{"ideas":[{"mode":"act","text":"Wave"}]}',
    });
    const signal = new AbortController().signal;

    const ideas = await generateSparkIdeas(
      [{ mode: LogEntryMode.DO, text: "Run" }],
      signal,
    );

    expect(ideas).toEqual([{ mode: LogEntryMode.DO, text: "Wave" }]);
    expect(buildContextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPrompt: SPARK_IDEAS_PROMPT,
        userMessage: buildSparkRequest([
          { mode: LogEntryMode.DO, text: "Run" },
        ]),
        maxPromptTokens: 6000,
        includeAuthorNote: false,
      }),
    );
    expect(sendRoleChatMock).toHaveBeenCalledWith(
      "utility",
      expect.objectContaining({
        model: "helper-model",
        stream: false,
        responseMode: ResponseMode.FREE_FORM,
      }),
      signal,
    );
  });

  it("stops before the model call once cancelled", async () => {
    const controller = new AbortController();
    buildContextMock.mockImplementation(async () => {
      controller.abort();
      return { messages: [], promptBudget: 1, usedTokens: 0 };
    });

    await expect(generateSparkIdeas([], controller.signal)).rejects.toThrow();
    expect(sendRoleChatMock).not.toHaveBeenCalled();
  });
});
