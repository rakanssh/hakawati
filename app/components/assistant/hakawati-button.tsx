import { useEffect, useState, type RefObject } from "react";
import { useLingui } from "@lingui/react/macro";
import { useRouterState } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { FezIcon } from "@/components/ui/fez-icon";
import { useIsMobile } from "@/hooks/useIsMobile";
import { isTextEntry } from "@/lib/keyboard";
import { useStoryPanelStore } from "@/store/useStoryPanelStore";

function useEditingText() {
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const focusIn = (event: FocusEvent) =>
      setEditing(isTextEntry(event.target));
    const focusOut = (event: FocusEvent) =>
      setEditing(isTextEntry(event.relatedTarget));
    document.addEventListener("focusin", focusIn);
    document.addEventListener("focusout", focusOut);
    return () => {
      document.removeEventListener("focusin", focusIn);
      document.removeEventListener("focusout", focusOut);
    };
  }, []);
  return editing;
}

function useScrollingDown(
  scroller: RefObject<HTMLElement | null>,
  page: string,
) {
  const [downOn, setDownOn] = useState<string | null>(null);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const position = () =>
      Math.max(
        0,
        Math.min(
          element.scrollTop,
          element.scrollHeight - element.clientHeight,
        ),
      );
    let last = position();
    const onScroll = () => {
      const top = position();
      if (Math.abs(top - last) < 8) return;
      setDownOn(top > last ? page : null);
      last = top;
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, [scroller, page]);
  return downOn === page;
}

export function HakawatiFab({
  scroller,
}: {
  scroller: RefObject<HTMLElement | null>;
}) {
  const { t } = useLingui();
  const { isMobilePlatform } = useIsMobile();
  const pathname = useRouterState({
    select: (state) => state.location.pathname ?? "",
  });
  const open = useStoryPanelStore((state) => state.open);
  const editing = useEditingText();
  const scrollingDown = useScrollingDown(scroller, pathname);

  // Play keeps Hakawati in its story panel, so its composer has the bottom to itself.
  if (
    !isMobilePlatform ||
    pathname.startsWith("/play") ||
    open ||
    editing ||
    scrollingDown
  )
    return null;

  return (
    <Button
      size="icon"
      data-hakawati-fab=""
      onClick={() => useStoryPanelStore.getState().setOpen(true)}
      aria-label={t`Hakawati`}
      className="fixed z-40 size-14 shadow-lg animate-in fade-in zoom-in-90 duration-150"
      style={{
        bottom: "calc(1rem + env(safe-area-inset-bottom))",
        insetInlineEnd:
          "calc(1rem + max(env(safe-area-inset-left), env(safe-area-inset-right)))",
      }}
    >
      <FezIcon className="size-6" />
    </Button>
  );
}
