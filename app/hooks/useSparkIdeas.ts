import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RADIX_LAYER_SELECTOR } from "@/lib/keyboard";
import { useTaleStore } from "@/store/useTaleStore";
import { generateSparkIdeas, type SparkIdea } from "@/services/llm/sparkIdeas";

type SparkStatus = "idle" | "loading" | "ready" | "error";

interface SparkState {
  moment: string | null;
  status: SparkStatus;
  ideas: SparkIdea[];
  seen: SparkIdea[];
  open: boolean;
  highlight: number | null;
}

const EMPTY: SparkState = {
  moment: null,
  status: "idle",
  ideas: [],
  seen: [],
  open: false,
  highlight: null,
};

function useStoryMoment(): string {
  return useTaleStore((state) => {
    const last = state.log.at(-1);
    return [state.id, last?.id ?? "", last?.text ?? ""].join("\u0000");
  });
}

export function useSparkIdeas(onPick: (idea: SparkIdea) => void) {
  const moment = useStoryMoment();
  const [state, setState] = useState<SparkState>(EMPTY);
  const controllerRef = useRef<AbortController | null>(null);
  const view = useMemo(
    () => (state.moment === moment ? state : { ...EMPTY, moment }),
    [moment, state],
  );

  const abort = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  useEffect(() => abort, [abort, moment]);

  const request = useCallback(
    (previous: SparkIdea[]) => {
      abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setState({
        ...EMPTY,
        moment,
        status: "loading",
        seen: previous,
        open: true,
      });
      const settle = (update: (current: SparkState) => SparkState) => {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setState(update);
        } else if (!controllerRef.current) {
          // Cancelled because the story moved on; it may move back to this moment.
          setState((current) =>
            current.moment === moment && current.status === "loading"
              ? { ...current, status: "idle", open: false }
              : current,
          );
        }
      };
      generateSparkIdeas(previous, controller.signal).then(
        (ideas) =>
          settle((current) => ({
            ...current,
            status: "ready",
            ideas,
            seen: [...previous, ...ideas],
          })),
        () => settle((current) => ({ ...current, status: "error" })),
      );
    },
    [abort, moment],
  );

  const close = useCallback(() => {
    abort();
    setState((current) => {
      if (!current.open && current.status !== "loading") return current;
      return current.status === "loading"
        ? { ...current, status: "idle", open: false }
        : { ...current, open: false, highlight: null };
    });
  }, [abort]);

  const toggle = useCallback(() => {
    if (view.open) close();
    else if (view.status === "ready")
      setState({ ...view, open: true, highlight: null });
    else request([]);
  }, [close, request, view]);

  const more = useCallback(() => request(view.seen), [request, view.seen]);

  const pick = useCallback(
    (idea: SparkIdea) => {
      close();
      onPick(idea);
    },
    [close, onPick],
  );

  useEffect(() => {
    if (!view.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector(RADIX_LAYER_SELECTOR)
      )
        return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [close, view.open]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent): boolean => {
      if (!view.open || event.nativeEvent.isComposing) return false;
      const count = view.ideas.length;
      if (view.status !== "ready" || !count) return false;
      const { highlight } = view;
      if (event.key === "ArrowUp") {
        const next =
          highlight === null ? count - 1 : Math.max(0, highlight - 1);
        setState({ ...view, highlight: next });
        return true;
      }
      if (event.key === "ArrowDown") {
        const next =
          highlight === null || highlight >= count - 1 ? null : highlight + 1;
        setState({ ...view, highlight: next });
        return true;
      }
      if (event.key === "Enter" && !event.shiftKey && highlight !== null) {
        pick(view.ideas[highlight]);
        return true;
      }
      return false;
    },
    [pick, view],
  );

  return {
    open: view.open,
    status: view.status,
    ideas: view.ideas,
    highlight: view.highlight,
    toggle,
    more,
    close,
    pick,
    handleKeyDown,
  };
}

export type SparkIdeas = ReturnType<typeof useSparkIdeas>;
