import { i18n } from "@lingui/core";
import type { SetStateAction } from "react";
import { toast } from "sonner";
import { create } from "zustand";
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

export const COMPOSER_DRAFT_KEY_PREFIX = "composer-draft:";
export const MAX_COMPOSER_DRAFTS = 50;

const STORAGE_WARNING_TOAST_ID = "composer-draft-storage";
const STORAGE_WARNING_FALLBACK =
  "Draft couldn't be saved to local storage and is only kept in memory.";

function getStorageWarningMessage(): string {
  try {
    return i18n.locale
      ? i18n._(
          "Draft couldn't be saved to local storage and is only kept in memory.",
        )
      : STORAGE_WARNING_FALLBACK;
  } catch {
    return STORAGE_WARNING_FALLBACK;
  }
}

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
  hydrateDrafts: () => void;
}

function hasOwnKey(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function setOwnKey(
  target: Record<string, ComposerDraft>,
  key: string,
  value: ComposerDraft,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function buildDraftMap(
  entries: Array<[string, ComposerDraft]>,
): Record<string, ComposerDraft> {
  const next: Record<string, ComposerDraft> = {};
  for (const [key, value] of entries) {
    setOwnKey(next, key, value);
  }
  return next;
}

export function getComposerDraft(
  drafts: Record<string, ComposerDraft>,
  taleId: string,
): ComposerDraft {
  return taleId && hasOwnKey(drafts, taleId)
    ? drafts[taleId]
    : DEFAULT_COMPOSER_DRAFT;
}

function storageKey(taleId: string): string {
  return `${COMPOSER_DRAFT_KEY_PREFIX}${taleId}`;
}

function normalizeComposerAction(action: unknown): Action {
  const candidate =
    action && typeof action === "object"
      ? (action as Partial<Action>)
      : undefined;
  const type = isComposerActionMode(candidate?.type)
    ? candidate.type
    : LogEntryMode.DO;
  return {
    type,
    isRolling: type !== LogEntryMode.STORY && candidate?.isRolling === true,
  };
}

function isDefaultDraft(text: string, action: Action): boolean {
  return (
    text === "" && action.type === LogEntryMode.DO && action.isRolling === false
  );
}

function parseStoredDraft(
  raw: string,
  clampFutureAt?: number,
): ComposerDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const candidate = parsed as Partial<ComposerDraft>;
  const text = typeof candidate.text === "string" ? candidate.text : "";
  const action = normalizeComposerAction(candidate.action);
  if (isDefaultDraft(text, action)) return null;

  let updatedAt =
    typeof candidate.updatedAt === "number" &&
    Number.isFinite(candidate.updatedAt) &&
    candidate.updatedAt >= 0
      ? candidate.updatedAt
      : 0;
  if (clampFutureAt !== undefined && updatedAt > clampFutureAt) {
    updatedAt = clampFutureAt;
  }
  return { text, action, updatedAt };
}

function nextUpdatedAt(drafts: Record<string, ComposerDraft>): number {
  let latest = 0;
  for (const draft of Object.values(drafts)) {
    if (draft.updatedAt > latest) latest = draft.updatedAt;
  }
  return Math.max(Date.now(), latest + 1);
}

function pruneDraftMap(
  drafts: Record<string, ComposerDraft>,
  protectedTaleId?: string,
): Record<string, ComposerDraft> {
  const entries = Object.entries(drafts);
  if (entries.length <= MAX_COMPOSER_DRAFTS) return drafts;

  const kept = entries
    .map(([taleId, draft], index) => ({ taleId, draft, index }))
    .sort(
      (a, b) =>
        Number(b.taleId === protectedTaleId) -
          Number(a.taleId === protectedTaleId) ||
        b.draft.updatedAt - a.draft.updatedAt ||
        b.index - a.index,
    )
    .slice(0, MAX_COMPOSER_DRAFTS)
    .map(({ taleId, draft }): [string, ComposerDraft] => [taleId, draft]);

  return buildDraftMap(kept);
}

const storageWarnedTaleIds = new Set<string>();

function listStoredDraftIds(): string[] {
  const ids: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith(COMPOSER_DRAFT_KEY_PREFIX)) continue;
      const taleId = key.slice(COMPOSER_DRAFT_KEY_PREFIX.length);
      if (taleId) ids.push(taleId);
    }
  } catch {
    return [];
  }
  return ids;
}

function readStoredDraftRaw(taleId: string): string | null {
  try {
    return localStorage.getItem(storageKey(taleId));
  } catch {
    return null;
  }
}

function removeStoredDraft(taleId: string): void {
  storageWarnedTaleIds.delete(taleId);
  try {
    localStorage.removeItem(storageKey(taleId));
  } catch {
    // Ignore storage removal errors.
  }
}

function loadAllStoredDrafts(): Record<string, ComposerDraft> {
  const now = Date.now();
  const entries: Array<[string, ComposerDraft]> = [];
  for (const taleId of listStoredDraftIds()) {
    const raw = readStoredDraftRaw(taleId);
    if (raw === null) continue;
    const draft = parseStoredDraft(raw, now);
    if (draft) entries.push([taleId, draft]);
  }
  return pruneDraftMap(buildDraftMap(entries));
}

function pruneStoredDrafts(
  protectedTaleId: string,
  maxKept = MAX_COMPOSER_DRAFTS,
): string[] {
  const taleIds = listStoredDraftIds();
  if (taleIds.length <= maxKept) return [];

  const ranked = taleIds
    .map((taleId, index) => {
      const raw = readStoredDraftRaw(taleId);
      const parsed = raw !== null ? parseStoredDraft(raw) : null;
      return { taleId, index, updatedAt: parsed ? parsed.updatedAt : -1 };
    })
    .sort(
      (a, b) =>
        Number(b.taleId === protectedTaleId) -
          Number(a.taleId === protectedTaleId) ||
        b.updatedAt - a.updatedAt ||
        b.index - a.index,
    );

  const evictedIds: string[] = [];
  for (const entry of ranked.slice(maxKept)) {
    removeStoredDraft(entry.taleId);
    evictedIds.push(entry.taleId);
  }
  return evictedIds;
}

function writeStoredDraft(
  taleId: string,
  draft: ComposerDraft,
  isNewKey: boolean,
): string[] {
  const serialized = JSON.stringify(draft);
  try {
    localStorage.setItem(storageKey(taleId), serialized);
    storageWarnedTaleIds.delete(taleId);
    return isNewKey ? pruneStoredDrafts(taleId, MAX_COMPOSER_DRAFTS) : [];
  } catch (error) {
    const maxKept =
      readStoredDraftRaw(taleId) !== null
        ? MAX_COMPOSER_DRAFTS
        : Math.max(0, MAX_COMPOSER_DRAFTS - 1);
    const evictedIds = pruneStoredDrafts(taleId, maxKept);
    if (evictedIds.length > 0) {
      try {
        localStorage.setItem(storageKey(taleId), serialized);
        storageWarnedTaleIds.delete(taleId);
        return evictedIds;
      } catch {
        // Fall through to memory-only warning.
      }
    }
    console.warn("Failed to persist composer draft:", error);
    if (!storageWarnedTaleIds.has(taleId)) {
      storageWarnedTaleIds.add(taleId);
      toast.warning(getStorageWarningMessage(), {
        id: STORAGE_WARNING_TOAST_ID,
      });
    }
    return evictedIds;
  }
}

function updateDraft(
  state: ComposerDraftStoreType,
  taleId: string,
  text: string,
  action: Action,
): Partial<ComposerDraftStoreType> {
  if (isDefaultDraft(text, action)) {
    removeStoredDraft(taleId);
    if (!hasOwnKey(state.drafts, taleId)) return state;
    return {
      drafts: buildDraftMap(
        Object.entries(state.drafts).filter(([id]) => id !== taleId),
      ),
    };
  }

  const nextDraft: ComposerDraft = {
    text,
    action,
    updatedAt: nextUpdatedAt(state.drafts),
  };
  const isNewKey = !hasOwnKey(state.drafts, taleId);
  const evicted = new Set(writeStoredDraft(taleId, nextDraft, isNewKey));
  evicted.delete(taleId);

  const nextEntries = Object.entries(state.drafts).filter(
    ([id]) => id !== taleId && !evicted.has(id),
  );
  nextEntries.push([taleId, nextDraft]);
  return { drafts: pruneDraftMap(buildDraftMap(nextEntries), taleId) };
}

/** Unsent composer drafts stored per tale across navigation, tale switches, and reloads. */
export const useComposerDraftStore = create<ComposerDraftStoreType>()(
  (set) => ({
    drafts: loadAllStoredDrafts(),
    setDraftText: (taleId, next) =>
      set((state) => {
        if (!taleId) return state;
        const current = getComposerDraft(state.drafts, taleId);
        const nextText = typeof next === "function" ? next(current.text) : next;
        if (nextText === current.text) return state;
        return updateDraft(state, taleId, nextText, current.action);
      }),
    setDraftAction: (taleId, next) =>
      set((state) => {
        if (!taleId) return state;
        const current = getComposerDraft(state.drafts, taleId);
        const nextAction = normalizeComposerAction(
          typeof next === "function" ? next(current.action) : next,
        );
        if (
          nextAction.type === current.action.type &&
          nextAction.isRolling === current.action.isRolling
        ) {
          return state;
        }
        return updateDraft(state, taleId, current.text, nextAction);
      }),
    clearDraft: (taleId) =>
      set((state) => {
        if (!taleId) return state;
        removeStoredDraft(taleId);
        if (!hasOwnKey(state.drafts, taleId)) return state;
        return {
          drafts: buildDraftMap(
            Object.entries(state.drafts).filter(([id]) => id !== taleId),
          ),
        };
      }),
    resetDrafts: () => {
      storageWarnedTaleIds.clear();
      for (const taleId of listStoredDraftIds()) removeStoredDraft(taleId);
      set((state) =>
        Object.keys(state.drafts).length === 0 ? state : { drafts: {} },
      );
    },
    hydrateDrafts: () => {
      storageWarnedTaleIds.clear();
      set({ drafts: loadAllStoredDrafts() });
    },
  }),
);
