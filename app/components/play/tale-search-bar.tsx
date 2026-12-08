import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useIsMobile } from "@/hooks/useIsMobile";
import { clearPassageHighlight } from "@/lib/reveal-passage";
import { cn } from "@/lib/utils";
import {
  goToLogEntry,
  searchTale,
  TALE_SEARCH_LIMIT,
  type TaleSearchMatch,
} from "@/services/tale-search";
import { useTaleSearchStore } from "@/store/useTaleSearchStore";
import { useTaleStore } from "@/store/useTaleStore";

const MIN_QUERY_LENGTH = 2;
const SEARCH_DELAY_MS = 200;
const OPEN_LAYER_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  "[data-radix-popper-content-wrapper]",
].join(", ");
const EDITABLE_SELECTOR =
  "input, textarea, select, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']";

const otherDialogOpen = () =>
  [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(
    (dialog) => !dialog.closest("[data-story-panel]"),
  );

function useTaleSearchShortcut() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.code !== "KeyF" ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        otherDialogOpen()
      )
        return;
      event.preventDefault();
      useTaleSearchStore.getState().openSearch();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

export function TaleSearchBar() {
  const open = useTaleSearchStore((state) => state.open);
  const taleId = useTaleStore((state) => state.id);
  useTaleSearchShortcut();

  useEffect(() => {
    useTaleSearchStore.getState().close();
  }, [taleId]);
  useEffect(() => () => useTaleSearchStore.getState().close(), []);

  return open ? <TaleSearchPanel /> : null;
}

function TaleSearchPanel() {
  const { t, i18n } = useLingui();
  const { isMobilePlatform } = useIsMobile();
  const focusRequest = useTaleSearchStore((state) => state.focusRequest);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef(0);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{
    phrase: string;
    matches: TaleSearchMatch[];
  } | null>(null);
  const [current, setCurrent] = useState(0);
  const numberFormat = useMemo(
    () => new Intl.NumberFormat(i18n.locale),
    [i18n.locale],
  );

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  useEffect(() => clearPassageHighlight, []);

  useEffect(() => {
    const phrase = query.trim();
    const request = ++requestRef.current;
    if (phrase.length < MIN_QUERY_LENGTH) {
      setResult(null);
      clearPassageHighlight();
      return;
    }
    const timer = window.setTimeout(() => {
      searchTale(phrase)
        .catch((error: unknown) => {
          console.error("Failed to search the tale:", error);
          return [];
        })
        .then((matches) => {
          if (request !== requestRef.current) return;
          setResult({ phrase, matches });
          setCurrent(0);
          if (matches[0]) void goToLogEntry(matches[0], { highlight: phrase });
          else clearPassageHighlight();
        });
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const close = () => {
    const hadFocus = panelRef.current?.contains(document.activeElement);
    useTaleSearchStore.getState().close();
    if (hadFocus && !isMobilePlatform) {
      document
        .querySelector<HTMLElement>("[data-composer-input]")
        ?.focus({ preventScroll: true });
    }
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector(OPEN_LAYER_SELECTOR))
        return;
      const target = event.target instanceof Element ? event.target : null;
      const inPanel = target && panelRef.current?.contains(target);
      if (!inPanel && target?.closest(EDITABLE_SELECTOR)) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const count = result?.matches.length ?? 0;
  const step = (delta: number) => {
    if (!result || count === 0) return;
    const next = (current + delta + count) % count;
    setCurrent(next);
    void goToLogEntry(result.matches[next], { highlight: result.phrase });
  };

  const status = !result
    ? null
    : count === 0
      ? t`No matches`
      : `${numberFormat.format(current + 1)}/${numberFormat.format(count)}${
          count >= TALE_SEARCH_LIMIT ? "+" : ""
        }`;
  const buttonClass = "size-8 shrink-0 phone:size-10";

  return (
    <div
      ref={panelRef}
      role="search"
      data-tale-search=""
      className={cn(
        "flex items-center gap-1 rounded-xs border bg-background/95 p-1 shadow-lg backdrop-blur-sm",
        isMobilePlatform
          ? "fixed inset-x-2 z-[60]"
          : "absolute inset-x-0 top-5 z-40 mx-auto w-[min(28rem,calc(100%-1.5rem))]",
      )}
      style={
        isMobilePlatform
          ? {
              top: "calc(env(safe-area-inset-top) + 0.375rem)",
              marginInline:
                "env(safe-area-inset-left) env(safe-area-inset-right)",
            }
          : undefined
      }
    >
      <SearchIcon className="ms-1.5 size-4 shrink-0 text-muted-foreground" />
      <Input
        ref={inputRef}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (isMobilePlatform) inputRef.current?.blur();
          else step(event.shiftKey ? -1 : 1);
        }}
        dir="auto"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        placeholder={t`Search the story`}
        aria-label={t`Search the story`}
        className="h-8 min-w-0 flex-1 border-0 bg-transparent px-1.5 shadow-none focus-visible:ring-0 dark:bg-transparent phone:h-10"
      />
      <span
        aria-live="polite"
        dir="ltr"
        className="shrink-0 px-1 text-xs tabular-nums text-muted-foreground"
      >
        {status}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={buttonClass}
        disabled={count === 0}
        aria-label={t`Older match`}
        title={t`Older match`}
        onClick={() => step(1)}
      >
        <ChevronUpIcon className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={buttonClass}
        disabled={count === 0}
        aria-label={t`Newer match`}
        title={t`Newer match`}
        onClick={() => step(-1)}
      >
        <ChevronDownIcon className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={buttonClass}
        aria-label={t`Close search`}
        title={t`Close search`}
        onClick={close}
      >
        <XIcon className="size-4" />
      </Button>
    </div>
  );
}
