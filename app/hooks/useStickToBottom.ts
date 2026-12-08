import { useRef, useState, useCallback, useEffect } from "react";

interface UseStickToBottomOptions {
  threshold?: number;
  scrollBehavior?: ScrollBehavior;
  infiniteScroll?: {
    loadThreshold: number;
    debounceMs: number;
    hasMore: boolean;
    isLoading: boolean;
    onLoadMore: () => Promise<void>;
  };
}

interface UseStickToBottomReturn {
  stickToBottom: boolean;
  setStickToBottom: (value: boolean) => void;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  handleScroll: () => void;
  loadingOlder: boolean;
}

export function useStickToBottom(
  options: UseStickToBottomOptions = {},
): UseStickToBottomReturn {
  const { threshold = 64, scrollBehavior = "smooth", infiniteScroll } = options;

  const [stickToBottom, setStickToBottom] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const loadDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const resizeWatchRef = useRef<{ el: HTMLElement; stop: () => void } | null>(
    null,
  );

  // Holds the bottom edge in place when the view resizes, as when the keyboard
  // opens. Uses the position from before the resize: growing may have clamped it.
  // A reader at the end stays at the end, even if new text arrived meanwhile.
  useEffect(() => {
    const el = viewportRef.current;
    if (resizeWatchRef.current?.el === el) return;
    resizeWatchRef.current?.stop();
    resizeWatchRef.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    let scrollTop = el.scrollTop;
    let atEnd = el.scrollHeight - height - scrollTop <= threshold;
    const onScroll = () => {
      if (el.clientHeight !== height) return;
      scrollTop = el.scrollTop;
      atEnd = el.scrollHeight - height - scrollTop <= threshold;
    };
    const observer = new ResizeObserver(() => {
      const next = el.clientHeight;
      if (next === height) return;
      el.scrollTop = atEnd ? el.scrollHeight - next : scrollTop + height - next;
      height = next;
      scrollTop = el.scrollTop;
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(el);
    resizeWatchRef.current = {
      el,
      stop: () => {
        observer.disconnect();
        el.removeEventListener("scroll", onScroll);
      },
    };
  });
  useEffect(
    () => () => {
      resizeWatchRef.current?.stop();
      resizeWatchRef.current = null;
    },
    [],
  );

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = scrollBehavior) => {
      setStickToBottom(true);
      // The very end, past any space a theme leaves under the last line, so
      // following new text never pulls the reader back up from the bottom.
      const el = viewportRef.current;
      el?.scrollTo({ top: el.scrollHeight, behavior });
    },
    [scrollBehavior],
  );

  const handleScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;

    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    setStickToBottom(distanceFromBottom <= threshold);

    if (infiniteScroll && !loadingOlder && !infiniteScroll.isLoading) {
      const { loadThreshold, debounceMs, hasMore, onLoadMore } = infiniteScroll;

      if (el.scrollTop < loadThreshold && hasMore) {
        if (loadDebounceTimerRef.current) {
          clearTimeout(loadDebounceTimerRef.current);
        }

        loadDebounceTimerRef.current = setTimeout(() => {
          setLoadingOlder(true);

          const scrollHeightBefore = el.scrollHeight;
          const scrollTopBefore = el.scrollTop;

          onLoadMore().finally(() => {
            setLoadingOlder(false);

            requestAnimationFrame(() => {
              if (viewportRef.current) {
                const scrollHeightAfter = viewportRef.current.scrollHeight;
                const heightDiff = scrollHeightAfter - scrollHeightBefore;
                viewportRef.current.scrollTop = scrollTopBefore + heightDiff;
              }
            });
          });
        }, debounceMs);
      }
    }
  }, [threshold, infiniteScroll, loadingOlder]);

  return {
    stickToBottom,
    setStickToBottom,
    viewportRef,
    scrollToBottom,
    handleScroll,
    loadingOlder,
  };
}
