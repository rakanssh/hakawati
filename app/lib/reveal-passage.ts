const FLASH_MS = 1600;
const HIGHLIGHT = "passage-match";
const timers = new WeakMap<HTMLElement, number>();

function passageElements(id: string): HTMLElement[] {
  const value = CSS.escape(id);
  return [
    ...document.querySelectorAll<HTMLElement>(
      `[data-story-segment-id="${value}"], [data-log-entry-id="${value}"]`,
    ),
  ];
}

export function isPassageShown(id: string): boolean {
  return passageElements(id).length > 0;
}

function textRanges(root: HTMLElement, needle: string): Range[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const starts: number[] = [];
  let text = "";
  for (const node of nodes) {
    starts.push(text.length);
    text += node.data;
  }
  const haystack = text.toLowerCase();
  if (haystack.length !== text.length) return [];

  const locate = (offset: number, end: boolean): [Text, number] => {
    let i = nodes.length - 1;
    while (i > 0 && (end ? starts[i] >= offset : starts[i] > offset)) i -= 1;
    return [nodes[i], offset - starts[i]];
  };
  const ranges: Range[] = [];
  for (
    let at = haystack.indexOf(needle);
    at >= 0 && needle.length > 0;
    at = haystack.indexOf(needle, at + needle.length)
  ) {
    const range = document.createRange();
    range.setStart(...locate(at, false));
    range.setEnd(...locate(at + needle.length, true));
    ranges.push(range);
  }
  return ranges;
}

export function clearPassageHighlight() {
  globalThis.CSS?.highlights?.delete(HIGHLIGHT);
}

function highlightText(elements: HTMLElement[], phrase: string | undefined) {
  const registry = globalThis.CSS?.highlights;
  if (!registry || typeof Highlight === "undefined") return;
  registry.delete(HIGHLIGHT);
  const needle = phrase?.trim().toLowerCase();
  if (!needle) return;
  const ranges = elements.flatMap((element) => textRanges(element, needle));
  if (ranges.length > 0) registry.set(HIGHLIGHT, new Highlight(...ranges));
}

export function revealPassage(
  id: string,
  options: { behavior?: ScrollBehavior; highlight?: string } = {},
): boolean {
  const elements = passageElements(id);
  if (elements.length === 0) return false;
  elements[0].scrollIntoView({
    block: "center",
    behavior: options.behavior ?? "smooth",
  });
  highlightText(elements, options.highlight);
  for (const element of elements) {
    window.clearTimeout(timers.get(element));
    element.removeAttribute("data-passage-flash");
    void element.offsetWidth;
    element.setAttribute("data-passage-flash", "");
    timers.set(
      element,
      window.setTimeout(
        () => element.removeAttribute("data-passage-flash"),
        FLASH_MS,
      ),
    );
  }
  return true;
}
