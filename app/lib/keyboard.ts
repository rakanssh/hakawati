const TEXT_ENTRY_SELECTOR = [
  "textarea",
  "select",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  "input:not([type=button],[type=checkbox],[type=color],[type=file],[type=radio],[type=range],[type=reset],[type=submit])",
].join(", ");

export const RADIX_LAYER_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  "[data-radix-popper-content-wrapper]",
].join(", ");

export const ESCAPE_LAYER_SELECTOR = [
  RADIX_LAYER_SELECTOR,
  "[data-tale-search]",
  "[data-spark-ideas]",
].join(", ");

export function isDialogOpen(): boolean {
  return (
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [aria-modal="true"]',
    ) !== null
  );
}

export function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(TEXT_ENTRY_SELECTOR) !== null
  );
}

export function keepFocus(event: { preventDefault(): void }) {
  event.preventDefault();
}
