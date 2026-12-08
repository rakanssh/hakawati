import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { CopyIcon, LibraryIcon } from "lucide-react";
import { toast } from "sonner";
import { useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { FezIcon } from "@/components/ui/fez-icon";
import { useIsMobile } from "@/hooks/useIsMobile";
import { copyTextToClipboard } from "@/lib/clipboard";
import {
  quoteForChat,
  readPassageSelection,
  storyCardTitleFrom,
  type PassageSelection,
} from "@/lib/text-selection";
import { useAssistantStore } from "@/store/useAssistantStore";
import { useStoryCardRequestStore } from "@/store/useStoryCardRequestStore";
import { useStoryPanelStore } from "@/store/useStoryPanelStore";

const MARGIN = 8;
const GAP = 8;
// Room under the selection for the phone's selection handles.
const HANDLE_ROOM = 36;
const SETTLE_MS = 150;

export function PassageSelectionActions({
  containerRef,
}: {
  containerRef: RefObject<HTMLElement | null>;
}) {
  const { t } = useLingui();
  const { isMobilePlatform } = useIsMobile();
  const [selection, setSelection] = useState<PassageSelection | null>(null);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const pillRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: number | undefined;
    let frame: number | undefined;
    let pointerDown = false;
    let pillPressed: number | undefined;
    const read = () => {
      const container = containerRef.current;
      const next = container ? readPassageSelection(container) : null;
      setSelection(
        next && next.rect.bottom > 0 && next.rect.top < window.innerHeight
          ? next
          : null,
      );
    };
    const settle = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(read, delay);
    };
    const onSelectionChange = () => {
      if (pillPressed !== undefined) return;
      const current = window.getSelection();
      if (!current || current.isCollapsed || pointerDown) {
        window.clearTimeout(timer);
        setSelection(null);
        return;
      }
      settle(SETTLE_MS);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-selection-actions]")
      ) {
        window.clearTimeout(pillPressed);
        // A tap clears the selection before its click lands; keep the actions until then.
        pillPressed = window.setTimeout(() => {
          pillPressed = undefined;
        }, 500);
        return;
      }
      pointerDown = true;
    };
    const onPointerUp = () => {
      if (!pointerDown) return;
      pointerDown = false;
      settle(0);
    };
    const onViewportChange = () => {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        if (!pointerDown && pillPressed === undefined) read();
      });
    };
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(pillPressed);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [containerRef]);

  useLayoutEffect(() => {
    const pill = pillRef.current;
    if (!selection || !pill) {
      setPosition(null);
      return;
    }
    const { rect } = selection;
    const { width, height } = pill.getBoundingClientRect();
    const above = rect.top - height - GAP;
    const below = rect.bottom + (isMobilePlatform ? HANDLE_ROOM : GAP);
    const fitsAbove = above >= MARGIN;
    const fitsBelow = below + height <= window.innerHeight - MARGIN;
    const top = isMobilePlatform
      ? fitsBelow || !fitsAbove
        ? below
        : above
      : fitsAbove || !fitsBelow
        ? above
        : below;
    const left = Math.min(
      Math.max(rect.left + rect.width / 2 - width / 2, MARGIN),
      window.innerWidth - width - MARGIN,
    );
    setPosition({
      left,
      top: Math.min(Math.max(top, MARGIN), window.innerHeight - height),
    });
  }, [selection, isMobilePlatform]);

  if (!selection) return null;

  const text = selection.text;
  const cardTitle = storyCardTitleFrom(text);
  const done = () => {
    window.getSelection()?.removeAllRanges();
    setSelection(null);
  };
  const copy = async () => {
    try {
      await copyTextToClipboard(text);
      toast.success(t`Copied`);
    } catch {
      toast.error(t`Couldn't copy`);
    }
    done();
  };
  const addStoryCard = (title: string) => {
    useStoryCardRequestStore.getState().request(title);
    const panel = useStoryPanelStore.getState();
    panel.setTab("cards");
    panel.setOpen(true);
    done();
  };
  const askHakawati = () => {
    const assistant = useAssistantStore.getState();
    assistant.setDraft(quoteForChat(text, assistant.draft));
    const panel = useStoryPanelStore.getState();
    panel.setTab("hakawati");
    panel.setOpen(true);
    assistant.requestComposerFocus();
    done();
  };

  return createPortal(
    <div
      ref={pillRef}
      role="toolbar"
      aria-label={t`Selection`}
      data-selection-actions=""
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      className="fixed z-40 flex items-center gap-0.5 rounded-md border border-border bg-popover p-0.5 text-popover-foreground shadow-md"
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        visibility: position ? "visible" : "hidden",
      }}
    >
      <Button variant="ghost" size="sm" onClick={() => void copy()}>
        <CopyIcon />
        {t`Copy`}
      </Button>
      {cardTitle ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => addStoryCard(cardTitle)}
        >
          <LibraryIcon />
          {t`Story Card`}
        </Button>
      ) : null}
      <Button variant="ghost" size="sm" onClick={askHakawati}>
        <FezIcon className="size-4" />
        {t`Ask Hakawati`}
      </Button>
    </div>,
    document.body,
  );
}
