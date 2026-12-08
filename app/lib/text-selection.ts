export const STORY_CARD_TITLE_MAX = 60;

export interface PassageSelection {
  text: string;
  rect: DOMRect;
}

export function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(
    selection && !selection.isCollapsed && selection.toString().trim(),
  );
}

const elementOf = (node: Node | null): Element | null =>
  node instanceof Element ? node : (node?.parentElement ?? null);

export function readPassageSelection(
  container: Element,
): PassageSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0)
    return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const range = selection.getRangeAt(0);
  const ancestor = elementOf(range.commonAncestorContainer);
  if (!ancestor || !container.contains(ancestor)) return null;
  if (ancestor.closest("[contenteditable='true'], input, textarea"))
    return null;
  return { text, rect: range.getBoundingClientRect() };
}

export function storyCardTitleFrom(text: string): string | null {
  const title = text.replace(/\s+/g, " ").trim();
  if (!title || /[\r\n]/.test(text.trim())) return null;
  return title.length <= STORY_CARD_TITLE_MAX ? title : null;
}

export function quoteForChat(text: string, draft: string): string {
  const quote = text
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  const before = draft.trimEnd();
  return before ? `${before}\n\n${quote}\n\n` : `${quote}\n\n`;
}
