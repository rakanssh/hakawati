import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { useRouterState } from "@tanstack/react-router";

const MIN_THUMB = 24;

interface Bar {
  top: number;
  height: number;
  end: number;
  thumbTop: number;
  thumbHeight: number;
}

// The page still scrolls across the whole window; only its scrollbar moves to the column's edge.
export function ColumnScrollbar({
  scroller,
}: {
  scroller: RefObject<HTMLDivElement | null>;
}) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const [bar, setBar] = useState<Bar | null>(null);

  useEffect(() => {
    const element = scroller.current;
    const row = element?.parentElement;
    if (!element || !row) return;
    let frame = 0;
    let column: HTMLElement | null = null;
    const resize = new ResizeObserver(() => measure());
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const found = element.querySelector<HTMLElement>("[data-page-column]");
        if (found !== column) {
          if (column) resize.unobserve(column);
          column = found;
          if (column) resize.observe(column);
        }
        const overflow = element.scrollHeight - element.clientHeight;
        if (!column || overflow <= 0) {
          delete element.dataset.columnScrollbar;
          setBar(null);
          return;
        }
        element.dataset.columnScrollbar = "";
        const rowBox = row.getBoundingClientRect();
        const columnBox = column.getBoundingClientRect();
        const rtl = getComputedStyle(element).direction === "rtl";
        const height = element.clientHeight;
        const track = height - 2;
        const thumbHeight = Math.max(
          MIN_THUMB,
          (track * element.clientHeight) / element.scrollHeight,
        );
        setBar({
          top: element.offsetTop,
          height,
          end: Math.max(
            0,
            rtl ? columnBox.left - rowBox.left : rowBox.right - columnBox.right,
          ),
          thumbTop: ((track - thumbHeight) * element.scrollTop) / overflow,
          thumbHeight,
        });
      });
    };
    measure();
    resize.observe(element);
    const mutations = new MutationObserver(measure);
    mutations.observe(element, { childList: true, subtree: true });
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      element.removeEventListener("scroll", measure);
      delete element.dataset.columnScrollbar;
    };
  }, [scroller, pathname]);

  const drag = useRef<{ startY: number; startTop: number; ratio: number }>(
    null,
  );

  if (!bar) return null;

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    const element = scroller.current;
    if (event.button !== 0 || !element) return;
    event.preventDefault();
    event.stopPropagation();
    const room = bar.height - 2 - bar.thumbHeight;
    drag.current = {
      startY: event.clientY,
      startTop: element.scrollTop,
      ratio:
        room > 0 ? (element.scrollHeight - element.clientHeight) / room : 0,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const element = scroller.current;
    if (!drag.current || !element) return;
    element.scrollTop =
      drag.current.startTop +
      (event.clientY - drag.current.startY) * drag.current.ratio;
  };

  const endDrag = () => {
    drag.current = null;
  };

  const pageTowards = (event: PointerEvent<HTMLDivElement>) => {
    const element = scroller.current;
    if (event.button !== 0 || !element) return;
    const offset =
      event.clientY - event.currentTarget.getBoundingClientRect().top;
    const direction = offset < bar.thumbTop ? -1 : 1;
    element.scrollBy({ top: direction * element.clientHeight * 0.9 });
  };

  return (
    <div
      aria-hidden="true"
      data-column-scrollbar-track=""
      onPointerDown={pageTowards}
      onWheel={(event) =>
        scroller.current?.scrollBy({ top: event.deltaY, left: event.deltaX })
      }
      className="absolute z-40 w-2.5 p-px"
      style={{ top: bar.top, height: bar.height, insetInlineEnd: bar.end }}
    >
      <div
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className="w-full rounded-full bg-border"
        style={{
          height: bar.thumbHeight,
          transform: `translateY(${bar.thumbTop}px)`,
        }}
      />
    </div>
  );
}
