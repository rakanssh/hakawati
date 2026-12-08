import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTaleStore } from "@/store/useTaleStore";
import { generateSparkIdeas, type SparkIdea } from "@/services/llm/sparkIdeas";

export type SparkStatus = "idle" | "loading" | "ready" | "error";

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

/** Ideas belong to the story as it stands: the tale and its latest entry as written. */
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
      generateSparkIdeas(previous, controller.signal).then(
        (ideas) => {
          if (controllerRef.current !== controller) return;
          controllerRef.current = null;
          setState((current) => ({
            ...current,
            status: "ready",
            ideas,
            seen: [...previous, ...ideas],
          }));
        },
        () => {
          if (controllerRef.current !== controller) return;
          controllerRef.current = null;
          setState((current) => ({ ...current, status: "error" }));
        },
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

  /** Arrow keys and Enter pick from the list while typing focus stays in the input. */
  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent): boolean => {
      if (!view.open || event.nativeEvent.isComposing) return false;
      if (event.key === "Escape") {
        close();
        return true;
      }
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
    [close, pick, view],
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
