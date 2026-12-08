import { describe, expect, it, vi } from "vitest";
import { parseOpenAIStream } from "@/services/llm/streaming";
import { ToolCallAccumulator } from "@/services/llm/tool-call-accumulator";
import { buildSparkRequest, parseSparkIdeas } from "@/services/llm/sparkIdeas";
import { scriptedChatCompletion } from "./scripted-models";

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

const assistantTools = [{ function: { name: "list_library" } }];

async function read(response: Response) {
  let content = "";
  const calls = new ToolCallAccumulator();
  for await (const chunk of parseOpenAIStream(response.body!)) {
    content += chunk.content ?? "";
    calls.add(chunk.tool_calls);
  }
  return { content, calls: calls.result().calls };
}

describe("browser preview scripted models", () => {
  it("answers Spark with ideas, and different ones for More ideas", async () => {
    const ask = async (previous: Parameters<typeof buildSparkRequest>[0]) => {
      const response = scriptedChatCompletion({
        stream: false,
        messages: [{ role: "user", content: buildSparkRequest(previous) }],
      });
      const body = (await response.json()) as {
        choices: Array<{ message: { content: string } }>;
      };
      return parseSparkIdeas(body.choices[0].message.content);
    };

    const first = await ask([]);
    const more = await ask(first);
    expect(first).toHaveLength(3);
    expect(more).toHaveLength(3);
    expect(more).not.toEqual(first);
  });

  it("narrates when Hakawati's tools are not offered", async () => {
    const { content } = await read(
      scriptedChatCompletion({
        stream: true,
        messages: [{ role: "user", content: "/tool get_tale {}" }],
      }),
    );
    expect(content).toContain("Scripted browser preview response");
  });

  it("calls the tools named in the player's message, split across chunks", async () => {
    const { content, calls } = await read(
      scriptedChatCompletion({
        stream: true,
        tools: assistantTools,
        messages: [
          {
            role: "user",
            content:
              '<context>\n{"page":"home"}\n</context>\n\n/tool list_library {"kind":"tales"}\n/tool get_tale',
          },
        ],
      }),
    );
    expect(content).toBe("Looking.");
    expect(calls.map((call) => call.function)).toEqual([
      { name: "list_library", arguments: '{"kind":"tales"}' },
      { name: "get_tale", arguments: "{}" },
    ]);
  });

  it("answers after tool results with what the tools returned", async () => {
    const { content, calls } = await read(
      scriptedChatCompletion({
        stream: true,
        tools: assistantTools,
        messages: [
          { role: "user", content: "/tool get_tale" },
          { role: "assistant", content: "" },
          { role: "tool", tool_call_id: "c", content: '{"page":"home"}' },
        ],
      }),
    );
    expect(calls).toEqual([]);
    expect(content).toContain('{"page":"home"}');
  });

  it("says how many images the player sent", async () => {
    const { content } = await read(
      scriptedChatCompletion({
        stream: true,
        tools: assistantTools,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "<context>{}</context>\n\nLook" },
              { type: "image_url" },
              { type: "image_url" },
            ],
          },
        ],
      }),
    );
    expect(content).toBe("Scripted Hakawati reply. Images: 2.");
  });

  it("keeps calling the tools on /loop until tools are turned off", async () => {
    const messages = [
      { role: "user", content: "/loop\n/tool get_tale" },
      { role: "assistant", content: "" },
      { role: "tool", tool_call_id: "c", content: "{}" },
    ];
    const again = await read(
      scriptedChatCompletion({ stream: true, tools: assistantTools, messages }),
    );
    expect(again.calls.map((call) => call.function.name)).toEqual(["get_tale"]);
    const done = await read(
      scriptedChatCompletion({
        stream: true,
        tools: assistantTools,
        tool_choice: "none",
        messages: [...messages, { role: "user", content: "Wrap up." }],
      }),
    );
    expect(done.calls).toEqual([]);
    expect(done.content).toBe("Scripted Hakawati reply.");
  });
});
