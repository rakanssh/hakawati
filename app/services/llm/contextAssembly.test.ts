import { beforeEach, describe, expect, it, vi } from "vitest";
import { textMatchesTrigger } from "@/lib/story-card-utils";
import { StorybookCategory, type StoryCard } from "@/types/context.type";
import { LogEntryMode, LogEntryRole, type LogEntry } from "@/types/log.type";
import {
  assembleContextMessages,
  injectMode,
  resolveActiveMemoryChapterCount,
  type AssembleContextMessagesParams,
} from "./contextAssembly";
import type { ChatMessage } from "./schema";
import { countMessageTokens } from "./tokenCounter";

vi.mock("@/prompts", () => ({
  getActiveContinuePrompt: () => "Continue the story.",
}));

const tokenizer = vi.hoisted(() => ({
  recording: false,
  inputs: [] as string[],
}));
vi.mock("tiktoken", async (importOriginal) => {
  const tiktoken = await importOriginal<typeof import("tiktoken")>();
  return {
    ...tiktoken,
    get_encoding: (name: Parameters<typeof tiktoken.get_encoding>[0]) => {
      const encoding = tiktoken.get_encoding(name);
      return {
        encode: (text: string) => {
          if (tokenizer.recording) tokenizer.inputs.push(text);
          return encoding.encode(text);
        },
      };
    },
  };
});

type Callback = [string, number?];

// Reference oracle that recounts the whole prompt on every candidate step.
function assembleByRecounting(
  params: AssembleContextMessagesParams,
  onCandidateTotal: (tokens: number) => void = () => {},
) {
  const { log, storyCards, requiredMeta, userMessage, promptBudget } = params;
  const lateMeta = params.lateMeta ?? [];
  const callbacks: Callback[] = [];
  const storyBookText = (
    cards: StoryCard[],
    heading = "**StoryBook:**",
  ): string =>
    cards.length
      ? `${heading}\n\n${cards
          .map((card, i) => `${i + 1}. ${card.title}\n${card.content}`)
          .join("\n\n")}`
      : "";
  const storyBook = (
    cards: StoryCard[],
    heading = "**StoryBook:**",
  ): ChatMessage[] =>
    cards.length
      ? [{ role: "system", content: storyBookText(cards, heading) }]
      : [];
  const mergeLeading = (pinnedCards: StoryCard[]): ChatMessage[] => {
    const pinnedText = storyBookText(pinnedCards, "**StoryBook:**");
    const extra = pinnedText ? [pinnedText] : [];
    if (requiredMeta.every((message) => message.role === "system")) {
      const parts = [
        ...requiredMeta.map((message) => message.content),
        ...extra,
      ].filter((part) => part.trim().length > 0);
      return parts.length
        ? [{ role: "system", content: parts.join("\n\n") }]
        : [];
    }
    return [
      ...requiredMeta,
      ...extra.map((content) => ({ role: "system" as const, content })),
    ];
  };
  const mergeLate = (triggeredCards: StoryCard[]): ChatMessage[] => {
    const triggeredText = storyBookText(
      triggeredCards,
      "**Relevant StoryBook:**",
    );
    if (lateMeta.every((message) => message.role === "system")) {
      const parts = [
        triggeredText,
        ...lateMeta.map((message) => message.content),
      ].filter((part) => part.trim().length > 0);
      return parts.length
        ? [{ role: "system", content: parts.join("\n\n") }]
        : [];
    }
    return [
      ...(triggeredText
        ? [{ role: "system" as const, content: triggeredText }]
        : []),
      ...lateMeta,
    ];
  };

  const required = [...requiredMeta, ...lateMeta, userMessage];
  const requiredTokens = countMessageTokens(required);
  if (requiredTokens > promptBudget)
    callbacks.push(["required", requiredTokens]);
  const pinned: StoryCard[] = [];
  const pinnedIds = new Set<string>();
  for (const card of storyCards) {
    if (!card.isPinned || pinnedIds.has(card.id)) continue;
    pinnedIds.add(card.id);
    pinned.push(card);
  }
  const pinnedMsg = storyBook(pinned);
  const withPinned = countMessageTokens([...required, ...pinnedMsg]);
  if (withPinned > promptBudget) callbacks.push(["pinned", withPinned]);

  const merged: Array<ChatMessage & { chainKey?: string }> = [];
  const effectiveLog = params.includeLogEntry
    ? log.filter(params.includeLogEntry)
    : log;
  for (const entry of effectiveLog) {
    const last = merged.at(-1);
    const chainKey = entry.chainId ?? entry.id;
    if (entry.role !== LogEntryRole.GM)
      merged.push({
        role: "user",
        content: injectMode(entry.text, entry.mode),
      });
    else if (last?.role === "assistant" && last.chainKey === chainKey)
      last.content += entry.text;
    else merged.push({ role: "assistant", content: entry.text, chainKey });
  }

  const triggeredIds = new Set<string>();
  const triggered = (extraIds: readonly string[] = []) => {
    const ids = new Set([...triggeredIds, ...extraIds]);
    const seen = new Set<string>();
    const list: StoryCard[] = [];
    for (const card of storyCards) {
      if (
        card.isPinned ||
        pinnedIds.has(card.id) ||
        !ids.has(card.id) ||
        seen.has(card.id)
      ) {
        continue;
      }
      seen.add(card.id);
      list.push(card);
    }
    return list;
  };
  const matching = (content: string) => {
    const text = content.toLowerCase();
    const found: StoryCard[] = [];
    for (const card of storyCards) {
      const matches = card.triggers.some((trigger) =>
        textMatchesTrigger(text, trigger),
      );
      if (card.isPinned || pinnedIds.has(card.id) || !matches) continue;
      if (found.some((other) => other.id === card.id)) continue;
      if (!triggeredIds.has(card.id)) found.push(card);
    }
    return found;
  };
  const current = params.currentText ? matching(params.currentText) : [];
  if (current.length) {
    const candidateTriggered = triggered(current.map((card) => card.id));
    const total = countMessageTokens([
      ...requiredMeta,
      ...pinnedMsg,
      ...storyBook(candidateTriggered, "**Relevant StoryBook:**"),
      ...lateMeta,
      userMessage,
    ]);
    onCandidateTotal(total);
    if (total <= promptBudget)
      current.forEach((card) => triggeredIds.add(card.id));
  }
  const selected: ChatMessage[] = [];
  let hitTokenLimit = false;
  for (const message of [...merged].reverse()) {
    if (
      message.role === "assistant" &&
      (message.content === "..." || message.content.trim() === "")
    )
      continue;
    const newCards = matching(message.content);
    const chatMessage = { role: message.role, content: message.content };
    const candidateTriggered = triggered(newCards.map((card) => card.id));
    const total = countMessageTokens([
      ...requiredMeta,
      ...pinnedMsg,
      ...selected,
      chatMessage,
      ...storyBook(candidateTriggered, "**Relevant StoryBook:**"),
      ...lateMeta,
      userMessage,
    ]);
    onCandidateTotal(total);
    if (total > promptBudget) {
      hitTokenLimit = true;
      break;
    }
    selected.unshift(chatMessage);
    newCards.forEach((card) => triggeredIds.add(card.id));
  }
  if (hitTokenLimit && selected.length === 0) callbacks.push(["no-history"]);

  const finalTriggered = triggered();
  const messages = [
    ...mergeLeading(pinned),
    ...selected,
    ...mergeLate(finalTriggered),
    userMessage,
  ];
  const usedTokens = countMessageTokens([
    ...requiredMeta,
    ...pinnedMsg,
    ...selected,
    ...storyBook(finalTriggered, "**Relevant StoryBook:**"),
    ...lateMeta,
    userMessage,
  ]);
  return { messages, usedTokens, callbacks };
}

function assemble(params: AssembleContextMessagesParams) {
  const callbacks: Callback[] = [];
  const result = assembleContextMessages({
    ...params,
    onRequiredTokensExceeded: (tokens) => callbacks.push(["required", tokens]),
    onRequiredWithPinnedExceeded: (tokens) =>
      callbacks.push(["pinned", tokens]),
    onNoHistoryIncluded: () => callbacks.push(["no-history"]),
  });
  return { ...result, callbacks };
}

function seededRandom(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 2 ** 32;
  };
}

// Fragments that tokenize differently once a GM chain joins them.
const words = [
  "The",
  " lantern",
  " lan",
  "tern",
  " hinges",
  " scre",
  "am",
  "Mira",
  " whisp",
  "ers.",
  " gate",
  " Gate 7",
  " drums",
  "\n\n",
  " ",
  " é",
  " 🙂",
];

function randomCase(seed: number) {
  const random = seededRandom(seed);
  const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];
  const phrase = (max: number) =>
    Array.from({ length: 1 + Math.floor(random() * max) }, () =>
      pick(words),
    ).join("");

  const log: LogEntry[] = [];
  let chainId = "chain-0";
  for (let i = 0; i < Math.floor(random() * 24); i += 1) {
    if (random() < 0.4) {
      log.push({
        id: `entry-${i}`,
        role: LogEntryRole.PLAYER,
        mode: pick([
          LogEntryMode.DO,
          LogEntryMode.SAY,
          LogEntryMode.STORY,
          LogEntryMode.DIRECT,
          undefined,
        ]),
        text: phrase(8),
      });
      continue;
    }
    if (random() < 0.5) chainId = `chain-${i}`;
    log.push({
      id: `entry-${i}`,
      role: LogEntryRole.GM,
      mode: LogEntryMode.STORY,
      text: pick([phrase(12), phrase(4), "...", "", " "]),
      ...(random() < 0.9 ? { chainId } : {}),
    });
  }
  const storyCards: StoryCard[] = Array.from(
    { length: Math.floor(random() * 6) },
    (_, i) => ({
      id: `card-${random() < 0.1 ? 0 : i}`,
      title: phrase(2),
      content: phrase(10),
      triggers: [pick(["gate", "mira", "DRUMS", "lantern", ""]), phrase(1)],
      category: StorybookCategory.CHARACTER,
      isPinned: random() < 0.25,
      createdAt: 0,
      updatedAt: 0,
    }),
  );
  const excluded = random() < 0.3 ? pick(log) : undefined;
  const params: AssembleContextMessagesParams = {
    log,
    storyCards,
    requiredMeta: [
      { role: "system", content: phrase(20) },
      ...(random() < 0.5
        ? [{ role: "system" as const, content: phrase(6) }]
        : []),
    ],
    lateMeta: random() < 0.5 ? [{ role: "system", content: phrase(5) }] : [],
    userMessage: { role: "user", content: phrase(6) },
    promptBudget: Number.POSITIVE_INFINITY,
    ...(excluded ? { includeLogEntry: (entry) => entry !== excluded } : {}),
  };
  if (random() < 0.6) params.currentText = phrase(4);
  return { params, log };
}

function player(id: string, text: string): LogEntry {
  return { id, role: LogEntryRole.PLAYER, mode: LogEntryMode.DO, text };
}

function gm(id: string, text: string, chainId = id): LogEntry {
  return { id, role: LogEntryRole.GM, mode: LogEntryMode.STORY, text, chainId };
}

describe("assembleContextMessages", () => {
  beforeEach(() => {
    tokenizer.recording = false;
    tokenizer.inputs.length = 0;
  });

  it("selects the same history as recounting the whole prompt for every message", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const { params, log } = randomCase(seed);
      const totals: number[] = [];
      assembleByRecounting(params, (total) => totals.push(total));
      const step = Math.ceil(totals.length / 6);
      const boundaries = totals.filter(
        (_, i) => i % step === 0 || i === totals.length - 1,
      );
      const required = countMessageTokens([
        ...params.requiredMeta,
        ...(params.lateMeta ?? []),
        params.userMessage,
      ]);
      const budgets = [
        0,
        required - 1,
        required,
        ...boundaries.flatMap((total) => [total - 1, total]),
      ];
      for (const promptBudget of budgets) {
        expect(
          assemble({ ...params, promptBudget }),
          `seed ${seed} budget ${promptBudget}`,
        ).toEqual(assembleByRecounting({ ...params, promptBudget }));
      }

      const edited = log.find((entry) => entry.text.trim());
      if (!edited) continue;
      edited.text += " The drums answer.";
      for (const promptBudget of budgets) {
        expect(
          assemble({ ...params, promptBudget }),
          `seed ${seed} edited, budget ${promptBudget}`,
        ).toEqual(assembleByRecounting({ ...params, promptBudget }));
      }
    }
  }, 30_000);

  it("sends cards named in the player's current entry", () => {
    const card = (id: string, trigger: string): StoryCard => ({
      id,
      title: id,
      content: `About ${id}.`,
      triggers: [trigger],
      category: StorybookCategory.CHARACTER,
      isPinned: false,
      createdAt: 0,
      updatedAt: 0,
    });
    const params: AssembleContextMessagesParams = {
      log: [gm("gm-1", "The gate creaks open.")],
      storyCards: [card("Mira", "mira"), card("Gate", "gate")],
      requiredMeta: [{ role: "system", content: "You are a narrator." }],
      userMessage: { role: "user", content: "Action: I call for Mira." },
      currentText: "I call for Mira.",
      promptBudget: 1_000_000,
    };
    const storyBook = (result: { messages: ChatMessage[] }) =>
      result.messages.find((message) =>
        message.content.startsWith("**Relevant StoryBook:**"),
      )?.content;

    expect(storyBook(assemble(params))).toContain("About Mira.");
    expect(storyBook(assemble(params))).toContain("About Gate.");
    expect(
      storyBook(assemble({ ...params, currentText: undefined })),
    ).not.toContain("About Mira.");
  });

  it("counts a continued GM reply as the joined text the model receives", () => {
    const parts = ["Mira whisp", "ers."];
    const count = (content: string) =>
      countMessageTokens([{ role: "assistant", content }]);
    expect(count(parts[0]) + count(parts[1])).toBeGreaterThan(
      count(parts.join("")) + 1,
    );
    const params: AssembleContextMessagesParams = {
      log: [gm("gm-1", parts[0], "chain"), gm("gm-2", parts[1], "chain")],
      storyCards: [],
      requiredMeta: [{ role: "system", content: "You are a narrator." }],
      userMessage: { role: "user", content: "I listen." },
      promptBudget: 0,
    };
    const budget =
      countMessageTokens([...params.requiredMeta, params.userMessage]) +
      count(parts.join(""));

    const result = assemble({ ...params, promptBudget: budget });

    expect(result.messages).toContainEqual({
      role: "assistant",
      content: "Mira whispers.",
    });
    expect(result.usedTokens).toBe(budget);
    expect(assemble({ ...params, promptBudget: budget - 1 }).messages).toEqual([
      ...params.requiredMeta,
      params.userMessage,
    ]);
  });

  describe("tokenizer work", () => {
    const longTale = (entries: number) =>
      Array.from({ length: entries }, (_, i) =>
        i % 2
          ? gm(`gm-${i}`, `The drums beat ${i} times beneath the gate.`)
          : player(`player-${i}`, `I count the drums, ${i}.`),
      );
    const request = (log: LogEntry[]): AssembleContextMessagesParams => ({
      log,
      storyCards: [],
      requiredMeta: [{ role: "system", content: "You are a narrator." }],
      lateMeta: [
        { role: "system", content: "**Author's Note:**\nStay tense." },
      ],
      userMessage: { role: "user", content: "I open the gate." },
      promptBudget: 1_000_000,
    });

    beforeEach(() => {
      tokenizer.recording = true;
    });

    it("counts each history message once and reuses the counts on the next request", () => {
      const log = longTale(200);
      const first = assembleContextMessages(request(log));
      const history = first.messages
        .slice(1, -2)
        .map((message) => message.content);
      expect(history).toHaveLength(200);
      for (const content of history) {
        expect(
          tokenizer.inputs.filter((input) => input === content),
        ).toHaveLength(1);
      }

      tokenizer.inputs.length = 0;
      expect(assembleContextMessages(request(log))).toEqual(first);
      const counted = new Set(history);
      expect(tokenizer.inputs.filter((input) => counted.has(input))).toEqual(
        [],
      );
    });

    it("tokenizes the same text for the next request however long the tale is", () => {
      const nextRequestInputs = (entries: number) => {
        const log = longTale(entries);
        assembleContextMessages(request(log));
        tokenizer.inputs.length = 0;
        assembleContextMessages(request(log));
        return [...tokenizer.inputs];
      };

      expect(nextRequestInputs(1000)).toEqual(nextRequestInputs(20));
    });
  });

  describe("story memory", () => {
    const long = (subject: string) =>
      `${subject} Sunlight slanted through the bookshop window while rain tapped the glass. `.repeat(
        10,
      );
    const story = (): LogEntry[] => [
      player("p0", "I open the shutters."),
      gm("g0", long("Morning.")),
      player("p1", "I make tea."),
      gm("g1", long("Noon.")),
      player("p2", "I ask Nadia."),
      gm("g2", "Nadia points to the poetry shelf."),
      player("p3", "I check behind it."),
      gm("g3", "A narrow ledger sits wedged in the dust."),
    ];
    const chapters = () => [
      {
        endEntryId: "g1",
        endIndex: 3,
        fromId: "p0",
        startIndex: 0,
        text: "You opened the shutters and shared mint tea with Nadia before noon.",
      },
    ];
    const request = (
      log: LogEntry[],
      promptBudget: number,
      memoryChapters = chapters(),
      oldestLoadedIndex = 0,
    ): AssembleContextMessagesParams => ({
      log,
      storyCards: [],
      requiredMeta: [{ role: "system", content: "You are a narrator." }],
      userMessage: { role: "user", content: "I lift the ledger." },
      promptBudget,
      memory: { chapters: memoryChapters, share: 0.3, oldestLoadedIndex },
    });
    const memoryBlock = (result: { messages: ChatMessage[] }) => {
      const content = result.messages.find((message) =>
        message.content.includes("**Story so far:**"),
      )?.content;
      return content
        ? content.slice(content.indexOf("**Story so far:**"))
        : undefined;
    };

    it("sends the whole history unchanged when no memory chapters exist", () => {
      const params = request(story(), 1_000_000, []);
      const withMemory = assemble(params);
      const without = assemble({ ...params, memory: undefined });

      expect(withMemory.messages).toEqual(without.messages);
      expect(withMemory.usedTokens).toBe(without.usedTokens);
      expect(withMemory.memory?.usedMemoryTokens).toBe(0);
      expect(without.memory).toBeUndefined();
    });

    it("expands chapters back to original passages when the full history fits the window", () => {
      const params = request(story(), 100_000);
      const withMemory = assemble(params);
      const without = assemble({ ...params, memory: undefined });

      expect(withMemory.messages).toEqual(without.messages);
      expect(withMemory.memory?.activeChapterCount).toBe(0);
      expect(memoryBlock(withMemory)).toBeUndefined();
    });

    it("uses the summary once raw passages outgrow the window, and expands only the newest chapters that fit", () => {
      const twoChapters = [
        {
          endEntryId: "g0",
          endIndex: 1,
          fromId: "p0",
          startIndex: 0,
          text: "You opened the shutters at dawn.",
        },
        {
          endEntryId: "g1",
          endIndex: 3,
          fromId: "p1",
          startIndex: 2,
          text: "You shared mint tea at noon.",
        },
      ];
      // Tight budget: neither chapter fits verbatim, so both stay summarized.
      const tight = assemble(request(story(), 220, twoChapters));
      expect(tight.memory?.activeChapterCount).toBe(2);
      expect(memoryBlock(tight)).toBe(
        "**Story so far:**\n\nYou opened the shutters at dawn.\n\nYou shared mint tea at noon.",
      );
      expect(tight.messages).toContainEqual({
        role: "assistant",
        content: "Nadia points to the poetry shelf.",
      });
      expect(
        tight.messages.some((message) => message.content.includes("Noon.")),
      ).toBe(false);

      // Medium budget: Chapter 2 fits verbatim alongside Chapter 1's summary, while Chapter 1 stays summarized.
      const ch2AndTailBudget =
        countMessageTokens([
          { role: "system", content: "You are a narrator." },
          {
            role: "system",
            content: "**Story so far:**\n\nYou opened the shutters at dawn.",
          },
          ...story()
            .slice(2)
            .map((entry) => ({
              role:
                entry.role === LogEntryRole.GM
                  ? ("assistant" as const)
                  : ("user" as const),
              content:
                entry.role === LogEntryRole.PLAYER
                  ? `Action: ${entry.text}`
                  : entry.text,
            })),
          { role: "user", content: "I lift the ledger." },
        ]) + 30;
      const expandedOne = assemble(
        request(story(), ch2AndTailBudget, twoChapters),
      );
      expect(expandedOne.memory?.activeChapterCount).toBe(1);
      expect(memoryBlock(expandedOne)).toBe(
        "**Story so far:**\n\nYou opened the shutters at dawn.",
      );
      expect(
        expandedOne.messages.some((message) =>
          message.content.includes("Noon."),
        ),
      ).toBe(true);
      expect(
        expandedOne.messages.some((message) =>
          message.content.includes("Morning."),
        ),
      ).toBe(false);
    });

    it("keeps chapters older than oldestLoadedIndex active even on a large context window", () => {
      const loadedTail = story().slice(4);
      const result = assemble(request(loadedTail, 100_000, chapters(), 4));

      expect(result.memory?.activeChapterCount).toBe(1);
      expect(memoryBlock(result)).toContain("shared mint tea with Nadia");
      expect(
        result.messages.some((message) =>
          message.content.includes("poetry shelf"),
        ),
      ).toBe(true);
    });

    it("merges selected chain passages and splits a long chain so its newest part still fits", () => {
      const log: LogEntry[] = [
        ...story().slice(0, 4),
        { ...gm("g2a", long("Old chain part.")), chainId: "chain-2" },
        { ...gm("g2b", "Recent part. "), chainId: "chain-2" },
        {
          ...gm("g2c", "Player story bit. "),
          chainId: "chain-2",
          isStoryInput: true,
        },
        { ...gm("g2d", "Final continuation."), chainId: "chain-2" },
      ];
      const result = assemble(request(log, 220));

      expect(result.messages).toContainEqual({
        role: "assistant",
        content: "Recent part. Player story bit. Final continuation.",
      });
      expect(
        result.messages.some((message) =>
          message.content.includes("Old chain part."),
        ),
      ).toBe(false);
    });

    it("does not trigger StoryBook cards from memory chapters", () => {
      const params: AssembleContextMessagesParams = {
        ...request(story(), 260, [
          {
            endEntryId: "g1",
            endIndex: 3,
            fromId: "p0",
            startIndex: 0,
            text: "Earlier, Tariq mentioned the harbor.",
          },
        ]),
        storyCards: [
          {
            id: "tariq",
            title: "Tariq",
            content: "Retired postman next door.",
            triggers: ["tariq"],
            category: StorybookCategory.CHARACTER,
            isPinned: false,
            createdAt: 0,
            updatedAt: 0,
          },
          {
            id: "nadia",
            title: "Nadia",
            content: "Bookshop owner.",
            triggers: ["nadia"],
            category: StorybookCategory.CHARACTER,
            isPinned: false,
            createdAt: 0,
            updatedAt: 0,
          },
        ],
      };
      const storyBook = assemble(params).messages.find((message) =>
        message.content.startsWith("**Relevant StoryBook:**"),
      )?.content;

      expect(storyBook).toContain("Bookshop owner.");
      expect(storyBook).not.toContain("Retired postman next door.");
    });

    it("limits card triggers to recent verbatim messages alongside memory chapters", () => {
      const lore = (id: string, trigger: string): StoryCard => ({
        id,
        title: id,
        content: `Lore for ${id}.`,
        triggers: [trigger],
        category: StorybookCategory.CHARACTER,
        isPinned: false,
        createdAt: 0,
        updatedAt: 0,
      });
      const params = (
        cardScanDepth: number | null,
      ): AssembleContextMessagesParams => ({
        ...request(story(), 260),
        storyCards: [lore("Nadia", "nadia"), lore("Ledger", "ledger")],
        cardScanDepth,
      });
      const storyBook = (result: { messages: ChatMessage[] }) =>
        result.messages.find((message) =>
          message.content.startsWith("**Relevant StoryBook:**"),
        )?.content ?? "";

      const recent = assemble(params(2));
      expect(memoryBlock(recent)).toBeDefined();
      expect(recent.messages).toContainEqual({
        role: "assistant",
        content: "Nadia points to the poetry shelf.",
      });
      expect(storyBook(recent)).toContain("Lore for Ledger.");
      expect(storyBook(recent)).not.toContain("Lore for Nadia.");
      expect(storyBook(assemble(params(3)))).toContain("Lore for Nadia.");
    });

    it("keeps room for memory chapters when recent verbatim would fill the window", () => {
      const log = [
        ...story().slice(0, 4),
        ...Array.from({ length: 4 }, (_, i) => gm(`r${i}`, long(`Late ${i}.`))),
      ];
      const budget =
        countMessageTokens([
          { role: "system", content: "You are a narrator." },
          { role: "user", content: "I lift the ledger." },
        ]) +
        countMessageTokens(
          log.slice(4).map((entry) => ({
            role: "assistant" as const,
            content: entry.text,
          })),
        );
      const result = assemble(request(log, budget));

      expect(memoryBlock(result)).toContain("shared mint tea with Nadia");
      expect(
        result.messages.some((message) => message.content.includes("Late 0.")),
      ).toBe(false);
      expect(
        result.messages.some((message) => message.content.includes("Late 3.")),
      ).toBe(true);
      expect(result.usedTokens).toBeLessThanOrEqual(budget);
    });

    it("matches assembleContextMessages activeChapterCount across tight, medium, and large budgets", () => {
      const log = story();
      const twoChapters = [
        {
          endEntryId: "g0",
          endIndex: 1,
          fromId: "p0",
          startIndex: 0,
          text: "Dawn.",
        },
        {
          endEntryId: "g1",
          endIndex: 3,
          fromId: "p1",
          startIndex: 2,
          text: "Noon.",
        },
      ];
      for (const budget of [180, 320, 420, 100_000]) {
        const assembled = assemble(request(log, budget, twoChapters));
        expect(
          resolveActiveMemoryChapterCount({
            log,
            oldestLoadedIndex: 0,
            chapters: twoChapters,
            historyBudget: assembled.memory!.historyBudget,
          }),
        ).toBe(assembled.memory!.activeChapterCount);
      }

      const tail = assemble(request(log.slice(2), 100_000, twoChapters, 2));
      expect(
        resolveActiveMemoryChapterCount({
          log: log.slice(2),
          oldestLoadedIndex: 2,
          chapters: twoChapters,
          historyBudget: tail.memory!.historyBudget,
        }),
      ).toBe(tail.memory!.activeChapterCount);
    });
  });

  describe("card scan depth", () => {
    const card = (id: string, trigger: string): StoryCard => ({
      id,
      title: id,
      content: `Lore for ${id}.`,
      triggers: [trigger],
      category: StorybookCategory.CHARACTER,
      isPinned: false,
      createdAt: 0,
      updatedAt: 0,
    });
    const request = (
      cardScanDepth?: number | null,
    ): AssembleContextMessagesParams => ({
      log: [
        player("p0", "I wave to Tariq."),
        gm("g0", "Tariq waves back from the harbor."),
        player("p1", "I walk to the bookshop."),
        gm("g1a", "Nadia looks up ", "chain"),
        gm("g1b", "from the counter.", "chain"),
        gm("g2", "..."),
        player("p2", "I browse the shelves."),
      ],
      storyCards: [
        card("Tariq", "tariq"),
        card("Nadia", "nadia"),
        card("Ledger", "ledger"),
      ],
      requiredMeta: [{ role: "system", content: "You are a narrator." }],
      userMessage: { role: "user", content: "Action: I open the ledger." },
      currentText: "I open the ledger.",
      promptBudget: 1_000_000,
      cardScanDepth,
    });
    const triggered = (params: AssembleContextMessagesParams) =>
      assemble(params).messages.find((message) =>
        message.content.startsWith("**Relevant StoryBook:**"),
      )?.content ?? "";

    it("triggers cards only from the most recent messages and the current entry", () => {
      const storyBook = triggered(request(2));

      expect(storyBook).toContain("Lore for Nadia.");
      expect(storyBook).toContain("Lore for Ledger.");
      expect(storyBook).not.toContain("Lore for Tariq.");
    });

    it("scans every message when no depth is set", () => {
      for (const depth of [undefined, null]) {
        const storyBook = triggered(request(depth));
        expect(storyBook).toContain("Lore for Tariq.");
        expect(storyBook).toContain("Lore for Nadia.");
      }
    });

    it("keeps messages outside the scan window in the history", () => {
      const { messages } = assemble(request(1));

      expect(messages).toContainEqual({
        role: "assistant",
        content: "Tariq waves back from the harbor.",
      });
      expect(triggered(request(1))).not.toContain("Lore for Nadia.");
      expect(triggered(request(1))).toContain("Lore for Ledger.");
    });
  });

  describe("prompt cache stability", () => {
    const card = (
      id: string,
      trigger: string,
      isPinned = false,
    ): StoryCard => ({
      id,
      title: id,
      content: `Lore for ${id}.`,
      triggers: [trigger],
      category: StorybookCategory.CHARACTER,
      isPinned,
      createdAt: 0,
      updatedAt: 0,
    });

    it("keeps leading system and history identical when triggered cards change", () => {
      const baseParams: Omit<
        AssembleContextMessagesParams,
        "currentText" | "userMessage"
      > = {
        log: [
          player("p1", "I enter the courtyard."),
          gm("g1", "Rain drips from the eaves."),
        ],
        storyCards: [
          card("PinnedHero", "never", true),
          card("Mira", "mira"),
          card("Gate", "gate"),
        ],
        requiredMeta: [
          { role: "system", content: "You are a narrator." },
          { role: "system", content: "**Plot:**\nFind the brass key." },
        ],
        lateMeta: [
          { role: "system", content: "**Author's Note:**\nKeep it grounded." },
        ],
        promptBudget: 100_000,
      };

      const turnA = assemble({
        ...baseParams,
        currentText: "I call for Mira.",
        userMessage: { role: "user", content: "Action: I call for Mira." },
      });
      const turnB = assemble({
        ...baseParams,
        currentText: "I inspect the gate.",
        userMessage: { role: "user", content: "Action: I inspect the gate." },
      });

      // Single leading system message (instructions + plot + pinned cards),
      // history, single late system message (triggered cards + author's note), user.
      expect(turnA.messages).toHaveLength(5);
      expect(turnA.messages[0].role).toBe("system");
      expect(turnA.messages[0].content).toContain("**StoryBook:**");
      expect(turnA.messages[0].content).toContain("PinnedHero");
      expect(turnA.messages[0].content).not.toContain("Mira");
      expect(turnA.messages[0].content).not.toContain("Gate");

      // Leading system and all history messages stay byte-for-byte identical.
      expect(turnA.messages.slice(0, 3)).toEqual(turnB.messages.slice(0, 3));

      // Triggered cards land in the late system message before Author's Note.
      const lateA = turnA.messages[3];
      const lateB = turnB.messages[3];
      expect(lateA.role).toBe("system");
      expect(lateA.content).toContain("**Relevant StoryBook:**");
      expect(lateA.content).toContain("Lore for Mira.");
      expect(lateA.content).not.toContain("Lore for Gate.");
      expect(lateA.content.indexOf("Lore for Mira.")).toBeLessThan(
        lateA.content.indexOf("**Author's Note:**"),
      );
      expect(lateB.content).toContain("Lore for Gate.");
      expect(lateB.content).not.toContain("Lore for Mira.");
    });
  });

  describe("injectMode", () => {
    it("formats modes cleanly and strips redundant outer quotes in SAY mode", () => {
      expect(injectMode("open the door", LogEntryMode.DO)).toBe(
        "Action: open the door",
      );
      expect(injectMode("Hello there", LogEntryMode.SAY)).toBe(
        'Dialogue: "Hello there"',
      );
      expect(injectMode('"Hello there"', LogEntryMode.SAY)).toBe(
        'Dialogue: "Hello there"',
      );
      expect(injectMode("“Hello there”", LogEntryMode.SAY)).toBe(
        'Dialogue: "Hello there"',
      );
      expect(injectMode("«مرحباً»", LogEntryMode.SAY)).toBe(
        'Dialogue: "مرحباً"',
      );
      expect(injectMode("“Wait,” I say, “stop!”", LogEntryMode.SAY)).toBe(
        'Dialogue: "“Wait,” I say, “stop!”"',
      );
      expect(injectMode("Make it rain", LogEntryMode.DIRECT)).toBe(
        "[Director's Note: Make it rain]",
      );
      expect(injectMode("The wind howls.", LogEntryMode.STORY)).toBe(
        "The wind howls.",
      );
      expect(injectMode("", LogEntryMode.CONTINUE)).toBe("Continue the story.");
    });

    it("places rolls outside Dialogue quotes and Director's Note brackets", () => {
      expect(injectMode("Hello [Roll: 42/100]", LogEntryMode.SAY)).toBe(
        'Dialogue: "Hello" [Roll: 42/100]',
      );
      expect(injectMode('"Hello" [Roll: 42/100]', LogEntryMode.SAY)).toBe(
        'Dialogue: "Hello" [Roll: 42/100]',
      );
      expect(
        injectMode("Make it rain [Roll: 19/100]", LogEntryMode.DIRECT),
      ).toBe("[Director's Note: Make it rain] [Roll: 19/100]");
      expect(injectMode("Jump [Roll: 91/100]", LogEntryMode.DO)).toBe(
        "Action: Jump [Roll: 91/100]",
      );
    });
  });
});
