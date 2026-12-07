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

export interface PendingComposerSubmission {
  id: string;
  text: string;
  action: Action;
}

export interface ComposerDraft {
  text: string;
  action: Action;
  updatedAt: number;
  pending?: PendingComposerSubmission;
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
  beginSubmission: (
    taleId: string,
    submission: PendingComposerSubmission,
  ) => void;
  commitSubmission: (taleId: string, submissionId: string) => void;
  rollbackSubmission: (taleId: string, submissionId: string) => void;
  clearDraft: (taleId: string) => void;
  resetDrafts: () => void;
  hydrateDrafts: () => void;
}

function hasOwnKey(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function setOwnKey<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneWithDraft(
  drafts: Record<string, ComposerDraft>,
  taleId: string,
  draft: ComposerDraft,
): Record<string, ComposerDraft> {
  const next: Record<string, ComposerDraft> = {};
  for (const [key, value] of Object.entries(drafts)) {
    setOwnKey(next, key, value);
  }
  setOwnKey(next, taleId, draft);
  return next;
}

function omitDraft(
  drafts: Record<string, ComposerDraft>,
  taleId: string,
): Record<string, ComposerDraft> {
  const next: Record<string, ComposerDraft> = {};
  for (const [key, value] of Object.entries(drafts)) {
    if (key !== taleId) setOwnKey(next, key, value);
  }
  return next;
}

export function getComposerDraft(
  drafts: Record<string, ComposerDraft>,
  taleId: string,
): ComposerDraft {
  if (!taleId || !hasOwnKey(drafts, taleId)) {
    return DEFAULT_COMPOSER_DRAFT;
  }
  return drafts[taleId];
}

function draftStorageKey(taleId: string): string {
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
  const isRolling =
    type !== LogEntryMode.STORY && candidate?.isRolling === true;
  return { type, isRolling };
}

function normalizePendingSubmission(
  raw: unknown,
): PendingComposerSubmission | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const candidate = raw as Partial<PendingComposerSubmission>;
  if (typeof candidate.id !== "string" || !candidate.id) return undefined;
  if (typeof candidate.text !== "string" || !candidate.text) return undefined;
  return {
    id: candidate.id,
    text: candidate.text,
    action: normalizeComposerAction(candidate.action),
  };
}

function isDefaultDraft(
  text: string,
  action: Action,
  pending?: PendingComposerSubmission,
): boolean {
  return (
    !pending &&
    text === "" &&
    action.type === LogEntryMode.DO &&
    action.isRolling === false
  );
}

function combineRecoveredText(pendingText: string, newerText: string): string {
  if (!newerText) return pendingText;
  return `${pendingText}\n\n${newerText}`;
}

function parseStoredDraft(
  raw: string,
  now: number,
  { recoverPending }: { recoverPending: boolean },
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
  let text = typeof candidate.text === "string" ? candidate.text : "";
  let action = normalizeComposerAction(candidate.action);
  let pending = normalizePendingSubmission(candidate.pending);

  if (recoverPending && pending) {
    if (!text) {
      text = pending.text;
      action = pending.action;
    } else {
      text = combineRecoveredText(pending.text, text);
    }
    pending = undefined;
  }

  if (isDefaultDraft(text, action, pending)) return null;

  const updatedAt =
    typeof candidate.updatedAt === "number" &&
    Number.isFinite(candidate.updatedAt) &&
    candidate.updatedAt >= 0
      ? Math.min(candidate.updatedAt, now)
      : 0;

  return pending
    ? { text, action, updatedAt, pending }
    : { text, action, updatedAt };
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
  maxEntries = MAX_COMPOSER_DRAFTS,
  protectedTaleId?: string,
): { drafts: Record<string, ComposerDraft>; evictedIds: string[] } {
  const entries = Object.entries(drafts);
  if (entries.length <= maxEntries) return { drafts, evictedIds: [] };

  const ranked = entries
    .map(([taleId, draft], index) => ({
      taleId,
      draft,
      index,
      pinned: taleId === protectedTaleId || Boolean(draft.pending),
    }))
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.draft.updatedAt - a.draft.updatedAt ||
        b.index - a.index,
    );

  const kept = ranked.slice(0, maxEntries);
  const evictedIds = ranked.slice(maxEntries).map((item) => item.taleId);
  const next: Record<string, ComposerDraft> = {};
  for (const { taleId, draft } of kept) {
    setOwnKey(next, taleId, draft);
  }
  return { drafts: next, evictedIds };
}

const storageWarnedTaleIds = new Set<string>();

function readAllStorageDraftEntries(): Array<{
  taleId: string;
  raw: string;
}> {
  try {
    const entries: Array<{ taleId: string; raw: string }> = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith(COMPOSER_DRAFT_KEY_PREFIX)) continue;
      const taleId = key.slice(COMPOSER_DRAFT_KEY_PREFIX.length);
      if (!taleId) continue;
      const raw = localStorage.getItem(key);
      if (raw !== null) entries.push({ taleId, raw });
    }
    return entries;
  } catch {
    return [];
  }
}

function loadAllStoredDrafts(): Record<string, ComposerDraft> {
  const now = Date.now();
  const loaded: Record<string, ComposerDraft> = {};
  for (const { taleId, raw } of readAllStorageDraftEntries()) {
    const draft = parseStoredDraft(raw, now, { recoverPending: true });
    if (draft) setOwnKey(loaded, taleId, draft);
  }
  return pruneDraftMap(loaded).drafts;
}

function removeStoredDraft(taleId: string): void {
  storageWarnedTaleIds.delete(taleId);
  try {
    localStorage.removeItem(draftStorageKey(taleId));
  } catch {
    // Ignore storage removal errors.
  }
}

function pruneStoredDrafts(protectedTaleId: string): string[] {
  const now = Date.now();
  const entries = readAllStorageDraftEntries();
  if (entries.length <= MAX_COMPOSER_DRAFTS) return [];

  const ranked = entries
    .map(({ taleId, raw }, index) => {
      const parsed = parseStoredDraft(raw, now, { recoverPending: false });
      return {
        taleId,
        index,
        updatedAt: parsed ? parsed.updatedAt : -1,
        pinned: taleId === protectedTaleId || Boolean(parsed?.pending),
      };
    })
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.updatedAt - a.updatedAt ||
        b.index - a.index,
    );

  const evictedIds: string[] = [];
  for (const entry of ranked.slice(MAX_COMPOSER_DRAFTS)) {
    removeStoredDraft(entry.taleId);
    evictedIds.push(entry.taleId);
  }
  return evictedIds;
}

function writeStoredDraft(taleId: string, draft: ComposerDraft): string[] {
  const serialized = JSON.stringify(draft);
  try {
    localStorage.setItem(draftStorageKey(taleId), serialized);
    storageWarnedTaleIds.delete(taleId);
    return pruneStoredDrafts(taleId);
  } catch (error) {
    // Free excess older drafts once and retry before keeping this draft in memory only.
    const evictedIds = pruneStoredDrafts(taleId);
    if (evictedIds.length > 0) {
      try {
        localStorage.setItem(draftStorageKey(taleId), serialized);
        storageWarnedTaleIds.delete(taleId);
        return evictedIds;
      } catch {
        // Fall through to memory-only warning.
      }
    }
    console.warn("Failed to persist composer draft:", error);
    if (!storageWarnedTaleIds.has(taleId)) {
      storageWarnedTaleIds.add(taleId);
      toast.warning(
        "Draft is too large for browser storage and is only kept in memory until sent.",
        { id: STORAGE_WARNING_TOAST_ID },
      );
    }
    return evictedIds;
  }
}

function removeAllStoredDrafts(): void {
  storageWarnedTaleIds.clear();
  for (const { taleId } of readAllStorageDraftEntries()) {
    removeStoredDraft(taleId);
  }
}

/** Unsent composer drafts per tale, stored independently per tale across reloads and instances. */
export const useComposerDraftStore = create<ComposerDraftStoreType>()(
  (set) => ({
    drafts: loadAllStoredDrafts(),
    setDraftText: (taleId, next) =>
      set((state) => {
        if (!taleId) return state;
        const current = getComposerDraft(state.drafts, taleId);
        const nextText = typeof next === "function" ? next(current.text) : next;
        if (nextText === current.text) return state;

        if (isDefaultDraft(nextText, current.action, current.pending)) {
          removeStoredDraft(taleId);
          if (!hasOwnKey(state.drafts, taleId)) return state;
          return { drafts: omitDraft(state.drafts, taleId) };
        }

        const nextDraft: ComposerDraft = current.pending
          ? {
              text: nextText,
              action: current.action,
              updatedAt: nextUpdatedAt(state.drafts),
              pending: current.pending,
            }
          : {
              text: nextText,
              action: current.action,
              updatedAt: nextUpdatedAt(state.drafts),
            };
        const evictedFromStorage = writeStoredDraft(taleId, nextDraft);
        let nextDrafts = cloneWithDraft(state.drafts, taleId, nextDraft);
        for (const evictedId of evictedFromStorage) {
          if (evictedId !== taleId)
            nextDrafts = omitDraft(nextDrafts, evictedId);
        }
        return {
          drafts: pruneDraftMap(nextDrafts, MAX_COMPOSER_DRAFTS, taleId).drafts,
        };
      }),
    setDraftAction: (taleId, next) =>
      set((state) => {
        if (!taleId) return state;
        const current = getComposerDraft(state.drafts, taleId);
        const resolved =
          typeof next === "function" ? next(current.action) : next;
        const nextAction = normalizeComposerAction(resolved);
        if (
          nextAction.type === current.action.type &&
          nextAction.isRolling === current.action.isRolling
        ) {
          return state;
        }

        if (isDefaultDraft(current.text, nextAction, current.pending)) {
          removeStoredDraft(taleId);
          if (!hasOwnKey(state.drafts, taleId)) return state;
          return { drafts: omitDraft(state.drafts, taleId) };
        }

        const nextDraft: ComposerDraft = current.pending
          ? {
              text: current.text,
              action: nextAction,
              updatedAt: nextUpdatedAt(state.drafts),
              pending: current.pending,
            }
          : {
              text: current.text,
              action: nextAction,
              updatedAt: nextUpdatedAt(state.drafts),
            };
        const evictedFromStorage = writeStoredDraft(taleId, nextDraft);
        let nextDrafts = cloneWithDraft(state.drafts, taleId, nextDraft);
        for (const evictedId of evictedFromStorage) {
          if (evictedId !== taleId)
            nextDrafts = omitDraft(nextDrafts, evictedId);
        }
        return {
          drafts: pruneDraftMap(nextDrafts, MAX_COMPOSER_DRAFTS, taleId).drafts,
        };
      }),
    beginSubmission: (taleId, submission) =>
      set((state) => {
        if (!taleId || !submission.id || !submission.text) return state;
        const current = getComposerDraft(state.drafts, taleId);
        const normalizedAction = normalizeComposerAction(submission.action);
        const nextAction: Action = {
          type: current.action.type,
          isRolling: false,
        };
        const nextDraft: ComposerDraft = {
          text: "",
          action: nextAction,
          updatedAt: nextUpdatedAt(state.drafts),
          pending: {
            id: submission.id,
            text: submission.text,
            action: normalizedAction,
          },
        };
        const evictedFromStorage = writeStoredDraft(taleId, nextDraft);
        let nextDrafts = cloneWithDraft(state.drafts, taleId, nextDraft);
        for (const evictedId of evictedFromStorage) {
          if (evictedId !== taleId)
            nextDrafts = omitDraft(nextDrafts, evictedId);
        }
        return {
          drafts: pruneDraftMap(nextDrafts, MAX_COMPOSER_DRAFTS, taleId).drafts,
        };
      }),
    commitSubmission: (taleId, submissionId) =>
      set((state) => {
        if (!taleId || !hasOwnKey(state.drafts, taleId)) return state;
        const current = state.drafts[taleId];
        if (current.pending?.id !== submissionId) return state;

        if (isDefaultDraft(current.text, current.action)) {
          removeStoredDraft(taleId);
          return { drafts: omitDraft(state.drafts, taleId) };
        }

        const nextDraft: ComposerDraft = {
          text: current.text,
          action: current.action,
          updatedAt: current.updatedAt,
        };
        writeStoredDraft(taleId, nextDraft);
        return { drafts: cloneWithDraft(state.drafts, taleId, nextDraft) };
      }),
    rollbackSubmission: (taleId, submissionId) =>
      set((state) => {
        if (!taleId || !hasOwnKey(state.drafts, taleId)) return state;
        const current = state.drafts[taleId];
        if (current.pending?.id !== submissionId) return state;

        const pending = current.pending;
        const hasNewerText = current.text.length > 0;
        const restoredDraft: ComposerDraft = {
          text: hasNewerText
            ? combineRecoveredText(pending.text, current.text)
            : pending.text,
          // Keep an unrelated newer draft's mode and Roll intact; restore the
          // failed submission's action only when restoring it on its own.
          action: hasNewerText ? current.action : pending.action,
          updatedAt: nextUpdatedAt(state.drafts),
        };
        const evictedFromStorage = writeStoredDraft(taleId, restoredDraft);
        let nextDrafts = cloneWithDraft(state.drafts, taleId, restoredDraft);
        for (const evictedId of evictedFromStorage) {
          if (evictedId !== taleId)
            nextDrafts = omitDraft(nextDrafts, evictedId);
        }
        return {
          drafts: pruneDraftMap(nextDrafts, MAX_COMPOSER_DRAFTS, taleId).drafts,
        };
      }),
    clearDraft: (taleId) =>
      set((state) => {
        if (!taleId) return state;
        removeStoredDraft(taleId);
        if (!hasOwnKey(state.drafts, taleId)) return state;
        return { drafts: omitDraft(state.drafts, taleId) };
      }),
    resetDrafts: () => {
      removeAllStoredDrafts();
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

if (
  typeof window !== "undefined" &&
  typeof window.addEventListener === "function"
) {
  window.addEventListener("storage", (event) => {
    if (event.key === null) {
      storageWarnedTaleIds.clear();
      useComposerDraftStore.setState({ drafts: {} });
      return;
    }
    if (!event.key.startsWith(COMPOSER_DRAFT_KEY_PREFIX)) return;
    const taleId = event.key.slice(COMPOSER_DRAFT_KEY_PREFIX.length);
    if (!taleId) return;

    if (event.newValue === null) {
      storageWarnedTaleIds.delete(taleId);
      useComposerDraftStore.setState((state) => {
        if (!hasOwnKey(state.drafts, taleId)) return state;
        return { drafts: omitDraft(state.drafts, taleId) };
      });
      return;
    }

    const parsed = parseStoredDraft(event.newValue, Date.now(), {
      recoverPending: false,
    });
    useComposerDraftStore.setState((state) => {
      if (!parsed) {
        if (!hasOwnKey(state.drafts, taleId)) return state;
        return { drafts: omitDraft(state.drafts, taleId) };
      }
      const nextDrafts = cloneWithDraft(state.drafts, taleId, parsed);
      return {
        drafts: pruneDraftMap(nextDrafts, MAX_COMPOSER_DRAFTS, taleId).drafts,
      };
    });
  });
}
