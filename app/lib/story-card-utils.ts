import { StoryCard, StorybookCategory } from "@/types/context.type";

type StoryCardLike = Pick<StoryCard, "id" | "title" | "triggers" | "content"> &
  Partial<Pick<StoryCard, "category" | "isPinned" | "createdAt" | "updatedAt">>;

export function normalizeStorybookCategory(
  category: string | undefined,
): StorybookCategory {
  const validCategories = Object.values(StorybookCategory) as string[];
  return category && validCategories.includes(category)
    ? (category as StorybookCategory)
    : StorybookCategory.UNCATEGORIZED;
}

export function normalizeStoryCard(card: StoryCardLike): StoryCard {
  const now = Date.now();
  return {
    id: card.id,
    title: card.title,
    triggers: card.triggers || [],
    content: card.content,
    category: normalizeStorybookCategory(card.category),
    isPinned: card.isPinned || false,
    createdAt: card.createdAt || now,
    updatedAt: card.updatedAt || now,
  };
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
const LETTER = /\p{L}/u;
// Scripts that separate words with spaces; others (Arabic clitics, CJK) keep substring matching.
const WORD_SCRIPT_LETTER =
  /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
const PLURAL_SUFFIXES = ["s", "es"];
const MAX_PREPARED_TRIGGERS = 2000;

type PreparedTrigger = {
  needle: string;
  wholeWord: boolean;
  checkStart: boolean;
  checkEnd: boolean;
};

const preparedTriggers = new Map<string, PreparedTrigger>();

function isWordCharAt(text: string, index: number): boolean {
  const codePoint = text.codePointAt(index);
  return (
    codePoint !== undefined && WORD_CHAR.test(String.fromCodePoint(codePoint))
  );
}

function isWordCharBefore(text: string, index: number): boolean {
  if (index <= 0) return false;
  let start = index - 1;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff && start > 0) {
    const high = text.charCodeAt(start - 1);
    if (high >= 0xd800 && high <= 0xdbff) start -= 1;
  }
  return isWordCharAt(text, start);
}

function prepareTrigger(trigger: string): PreparedTrigger {
  const cached = preparedTriggers.get(trigger);
  if (cached) return cached;

  const lower = trigger.toLowerCase();
  const letters = [...lower].filter((char) => LETTER.test(char));
  const wholeWord =
    letters.length > 0 &&
    letters.every((char) => WORD_SCRIPT_LETTER.test(char));
  const needle = wholeWord ? lower.trim() : lower;
  const prepared = {
    needle,
    wholeWord,
    checkStart: wholeWord && isWordCharAt(needle, 0),
    checkEnd: wholeWord && isWordCharBefore(needle, needle.length),
  };

  if (preparedTriggers.size >= MAX_PREPARED_TRIGGERS) preparedTriggers.clear();
  preparedTriggers.set(trigger, prepared);
  return prepared;
}

function endsWord(text: string, end: number): boolean {
  if (!isWordCharAt(text, end)) return true;
  return PLURAL_SUFFIXES.some(
    (suffix) =>
      text.startsWith(suffix, end) && !isWordCharAt(text, end + suffix.length),
  );
}

export function textMatchesTrigger(
  lowercaseText: string,
  trigger: string,
): boolean {
  const { needle, wholeWord, checkStart, checkEnd } = prepareTrigger(trigger);
  if (!needle) return false;
  if (!wholeWord) return lowercaseText.includes(needle);

  for (
    let at = lowercaseText.indexOf(needle);
    at >= 0;
    at = lowercaseText.indexOf(needle, at + 1)
  ) {
    if (checkStart && isWordCharBefore(lowercaseText, at)) continue;
    if (checkEnd && !endsWord(lowercaseText, at + needle.length)) continue;
    return true;
  }
  return false;
}
