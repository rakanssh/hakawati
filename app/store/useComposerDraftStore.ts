import type { SetStateAction } from "react";
import { create } from "zustand";
import {
  createJSONStorage,
  persist,
  type StateStorage,
} from "zustand/middleware";
import type { Action } from "@/lib/play-utils";
import { LogEntryMode } from "@/types/log.type";

export const COMPOSER_ACTION_MODES = [
  LogEntryMode.DO,
  LogEntryMode.SAY,
  LogEntryMode.STORY,
  LogEntryMode.DIRECT,
] as const;

export type ComposerActionMode = (typeof COMPOSER_ACTION_MODES)[number];

export function isComposerActionMode(
  mode: unknown,
): mode is ComposerActionMode {
  return COMPOSER_ACTION_MODES.includes(mode as ComposerActionMode);
}

export const MAX_COMPOSER_DRAFTS = 50;

export interface ComposerDraft {
  text: string;
  action: Action;
  updatedAt: number;
}

export const DEFAULT_COMPOSER_ACTION: Readonly<Action> = Object.freeze({
  type: LogEntryMode.DO,
  isRolling: false,
});

export const DEFAULT_COMPOSER_DRAFT: Readonly<ComposerDraft> = Object.freeze({
  text: "",
  action: DEFAULT_COMPOSER_ACTION,
  updatedAt: 0,
});

interface ComposerDraftStoreType {
  drafts: Record<string, ComposerDraft>;
  setDraftText: (taleId: string, next: SetStateAction<string>) => void;
  setDraftAction: (taleId: string, next: SetStateAction<Action>) => void;
  clearDraft: (taleId: string) => void;
  resetDrafts: () => void;
}

function normalizeComposerAction(action: unknown): Action {
  const candidate =
    action && typeof action === "object"
      ? (action as Partial<Action>)
      : undefined;
  const type = isComposerActionMode(candidate?.type)
    ? candidate.type
    : LogEntryMode.DO;
  const isRolling =
    type !== LogEntryMode.STORY && candidate?.isRolling === true;
  return { type, isRolling };
}

function isDefaultDraft(text: string, action: Action): boolean {
  return (
    text === "" && action.type === LogEntryMode.DO && action.isRolling === false
  );
}

function nextUpdatedAt(drafts: Record<string, ComposerDraft>): number {
  let latest = 0;
  for (const draft of Object.values(drafts)) {
    if (draft.updatedAt > latest) latest = draft.updatedAt;
  }
  return Math.max(Date.now(), latest + 1);
}

function pruneDrafts(
  drafts: Record<string, ComposerDraft>,
  maxEntries = MAX_COMPOSER_DRAFTS,
): Record<string, ComposerDraft> {
  const entries = Object.entries(drafts);
  if (entries.length <= maxEntries) return drafts;

  const kept = entries
    .map(([taleId, draft], index) => ({ taleId, draft, index }))
    .sort((a, b) => b.draft.updatedAt - a.draft.updatedAt || b.index - a.index)
    .slice(0, maxEntries);

  const next: Record<string, ComposerDraft> = {};
  for (const { taleId, draft } of kept) {
    next[taleId] = draft;
  }
  return next;
}

function sanitizeDrafts(raw: unknown): Record<string, ComposerDraft> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const now = Date.now();
  const cleaned: Record<string, ComposerDraft> = {};
  for (const [taleId, value] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (!taleId || !value || typeof value !== "object" || Array.isArray(value))
      continue;
    const candidate = value as Partial<ComposerDraft>;
    const text = typeof candidate.text === "string" ? candidate.text : "";
    const action = normalizeComposerAction(candidate.action);
    if (isDefaultDraft(text, action)) continue;

    const updatedAt =
      typeof candidate.updatedAt === "number" &&
      Number.isFinite(candidate.updatedAt) &&
      candidate.updatedAt >= 0
        ? Math.min(candidate.updatedAt, now)
        : 0;
    cleaned[taleId] = { text, action, updatedAt };
  }

  return pruneDrafts(cleaned);
}

const safeLocalStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value);
    } catch (error) {
      console.warn("Failed to persist composer drafts:", error);
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      // Ignore storage removal errors.
    }
  },
};

/** Unsent composer drafts per tale, kept across navigation, tale switches, and reloads. */
export const useComposerDraftStore = create<ComposerDraftStoreType>()(
  persist(
    (set) => ({
      drafts: {},
      setDraftText: (taleId, next) =>
        set((state) => {
          if (!taleId) return state;
          const current = state.drafts[taleId] ?? DEFAULT_COMPOSER_DRAFT;
          const nextText =
            typeof next === "function" ? next(current.text) : next;
          if (nextText === current.text) return state;

          if (isDefaultDraft(nextText, current.action)) {
            if (!(taleId in state.drafts)) return state;
            const { [taleId]: _removed, ...rest } = state.drafts;
            return { drafts: rest };
          }

          return {
            drafts: pruneDrafts({
              ...state.drafts,
              [taleId]: {
                text: nextText,
                action: current.action,
                updatedAt: nextUpdatedAt(state.drafts),
              },
            }),
          };
        }),
      setDraftAction: (taleId, next) =>
        set((state) => {
          if (!taleId) return state;
          const current = state.drafts[taleId] ?? DEFAULT_COMPOSER_DRAFT;
          const resolved =
            typeof next === "function" ? next(current.action) : next;
          const nextAction = normalizeComposerAction(resolved);
          if (
            nextAction.type === current.action.type &&
            nextAction.isRolling === current.action.isRolling
          ) {
            return state;
          }

          if (isDefaultDraft(current.text, nextAction)) {
            if (!(taleId in state.drafts)) return state;
            const { [taleId]: _removed, ...rest } = state.drafts;
            return { drafts: rest };
          }

          return {
            drafts: pruneDrafts({
              ...state.drafts,
              [taleId]: {
                text: current.text,
                action: nextAction,
                updatedAt: nextUpdatedAt(state.drafts),
              },
            }),
          };
        }),
      clearDraft: (taleId) =>
        set((state) => {
          if (!taleId || !(taleId in state.drafts)) return state;
          const { [taleId]: _removed, ...rest } = state.drafts;
          return { drafts: rest };
        }),
      resetDrafts: () =>
        set((state) =>
          Object.keys(state.drafts).length === 0 ? state : { drafts: {} },
        ),
    }),
    {
      name: "composer-drafts",
      storage: createJSONStorage(() => safeLocalStorage),
      partialize: (state) => ({
        drafts: state.drafts,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<ComposerDraftStoreType>;
        return {
          ...current,
          drafts: sanitizeDrafts(saved.drafts),
        };
      },
    },
  ),
);
