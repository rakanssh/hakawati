type Message = {
  role: string;
  content?: string | Array<{ type?: string; text?: string }> | null;
  tool_call_id?: string;
};

const textOf = (message: Message | undefined) =>
  typeof message?.content === "string"
    ? message.content
    : Array.isArray(message?.content)
      ? message.content.map((part) => part.text ?? "").join("")
      : "";

const imageCount = (message: Message | undefined) =>
  Array.isArray(message?.content)
    ? message.content.filter((part) => part.type === "image_url").length
    : 0;

type ChatRequest = {
  stream?: boolean;
  messages?: Message[];
  tools?: Array<{ function?: { name?: string } }>;
  tool_choice?: string;
};

type Delta = Record<string, unknown>;

const NARRATION =
  "*Scripted browser preview response.*\n\nThe lantern flickers. Somewhere beyond the doorway, footsteps pause, and a folded note slides across the threshold. You have a moment to decide what to do next.";

let callCount = 0;

function sse(deltas: Delta[], finishReason: string): Response {
  const frames = [
    ...deltas.map((delta) => ({
      choices: [{ index: 0, delta, finish_reason: null }],
    })),
    { choices: [{ index: 0, delta: {}, finish_reason: finishReason }] },
  ];
  const body =
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
    "data: [DONE]\n\n";
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

function reply(request: ChatRequest, content: string): Response {
  if (request.stream) return sse([{ content }], "stop");
  return Response.json({
    choices: [
      { message: { role: "assistant", content }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
}

const playerText = (content: string) =>
  content.replace(/^<context>[\s\S]*?<\/context>\s*/, "");

function requestedCalls(content: string) {
  return playerText(content)
    .split("\n")
    .flatMap((line) => {
      const match = /^\/tool\s+(\w+)\s*(.*)$/.exec(line.trim());
      return match ? [{ name: match[1], args: match[2].trim() || "{}" }] : [];
    });
}

function playerIndex(messages: Message[]) {
  const users = messages
    .flatMap((message, index) => (message.role === "user" ? [index] : []))
    .reverse();
  return (
    users.find((index) => textOf(messages[index]).startsWith("<context>")) ??
    users[0] ??
    -1
  );
}

function assistant(request: ChatRequest): Response {
  const messages = request.messages ?? [];
  const last = messages.at(-1);
  const playerAt = playerIndex(messages);
  const player = textOf(messages[playerAt]);
  const images = imageCount(messages[playerAt]);
  const plain = images
    ? `Scripted Hakawati reply. Images: ${images}.`
    : "Scripted Hakawati reply.";
  const usesTools = request.tool_choice !== "none";
  if (
    usesTools &&
    /^\/cutoff$/m.test(playerText(player)) &&
    messages.slice(playerAt + 1).some((message) => message.role === "tool")
  )
    return sse([{ content: "Writing every card at once" }], "length");
  const loops = usesTools && /^\/loop$/m.test(playerText(player));
  if (last?.role === "tool" && !loops) {
    const results: string[] = [];
    for (let i = messages.length - 1; messages[i]?.role === "tool"; i -= 1)
      results.unshift(textOf(messages[i]).slice(0, 400));
    return reply(
      request,
      `${plain}\n\n${results.map((r) => `- \`${r}\``).join("\n")}`,
    );
  }
  const calls = requestedCalls(player);
  if (!calls.length || !request.stream) return reply(request, plain);
  callCount += 1;
  const deltas: Delta[] = [{ content: "Looking." }];
  calls.forEach((call, index) => {
    const half = Math.ceil(call.args.length / 2);
    deltas.push(
      {
        tool_calls: [
          {
            index,
            id: `call_${callCount}_${index}`,
            type: "function",
            function: { name: call.name, arguments: "" },
          },
        ],
      },
      {
        tool_calls: [
          { index, function: { arguments: call.args.slice(0, half) } },
        ],
      },
      {
        tool_calls: [{ index, function: { arguments: call.args.slice(half) } }],
      },
    );
  });
  return sse(deltas, "tool_calls");
}

const MEMORY_MARKER = "Passages to summarize:";
const FOLD_MARKER = "Earlier summaries to condense:";

function storyMemorySummary(request: ChatRequest): Response {
  const user = textOf(request.messages?.at(-1));
  if (user.includes(FOLD_MARKER)) {
    return reply(
      request,
      "Earlier in the story, the traveler investigated the lantern-lit doorway and followed the folded notes deeper into the house.",
    );
  }
  const snippet = user
    .split(MEMORY_MARKER)[1]
    ?.replace(/\[(Player|Story)\]\s*/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
  return reply(
    request,
    snippet
      ? `Scripted summary: ${snippet}`
      : "Scripted summary of the earlier stretch.",
  );
}

const SPARK_MARKER = "next moves for the player character";
const SPARK_IDEAS = [
  [
    { mode: "act", text: "Unfold the note and read it by the lantern light." },
    { mode: "speak", text: "Who's out there? I can hear you breathing." },
    {
      mode: "act",
      text: "Blow out the lantern and wait by the door in the dark.",
    },
  ],
  [
    {
      mode: "act",
      text: "Follow the footsteps down the hall, one hand on the wall.",
    },
    { mode: "speak", text: "I know you're listening. Come in, I won't bite." },
    { mode: "act", text: "Slip the note back under the door and step away." },
  ],
];

function sparkIdeas(request: ChatRequest): Response {
  const more = textOf(request.messages?.at(-1)).includes("earlier ideas");
  return reply(request, JSON.stringify({ ideas: SPARK_IDEAS[more ? 1 : 0] }));
}

export function scriptedChatCompletion(request: ChatRequest): Response {
  const isAssistant = request.tools?.some(
    (tool) => tool.function?.name === "list_library",
  );
  if (isAssistant) return assistant(request);
  const user = textOf(request.messages?.at(-1));
  if (user.includes(SPARK_MARKER)) return sparkIdeas(request);
  if (user.includes(MEMORY_MARKER) || user.includes(FOLD_MARKER)) {
    return storyMemorySummary(request);
  }
  return reply(request, NARRATION);
}
