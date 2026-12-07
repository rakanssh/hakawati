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

export interface PendingComposerSubmission {
  /** Matches the LogEntry.id written to SQLite so interrupted submits can be reconciled. */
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
  reconcileInterruptedSubmission: (
    taleId: string,
    alreadySaved: boolean,
  ) => void;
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
  { clampFutureAt }: { clampFutureAt?: number } = {},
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
  const pending = normalizePendingSubmission(candidate.pending);

  if (isDefaultDraft(text, action, pending)) return null;

  let updatedAt =
    typeof candidate.updatedAt === "number" &&
    Number.isFinite(candidate.updatedAt) &&
    candidate.updatedAt >= 0
      ? candidate.updatedAt
      : 0;
  if (clampFutureAt !== undefined && updatedAt > clampFutureAt) {
    updatedAt = clampFutureAt;
  }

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

/** Tracks submissions currently in flight in this JS runtime (not persisted). */
const activeSubmissionIds = new Set<string>();
const storageWarnedTaleIds = new Set<string>();

function listStoredDraftTaleIds(): string[] {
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
    return localStorage.getItem(draftStorageKey(taleId));
  } catch {
    return null;
  }
}

function hasStoredDraftKey(taleId: string): boolean {
  return readStoredDraftRaw(taleId) !== null;
}

function loadAllStoredDrafts({
  clampFuture,
}: { clampFuture?: boolean } = {}): Record<string, ComposerDraft> {
  const clampFutureAt = clampFuture ? Date.now() : undefined;
  const loaded: Record<string, ComposerDraft> = {};
  for (const taleId of listStoredDraftTaleIds()) {
    const raw = readStoredDraftRaw(taleId);
    if (raw === null) continue;
    const draft = parseStoredDraft(raw, { clampFutureAt });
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

function pruneStoredDrafts(
  protectedTaleId: string,
  maxKept = MAX_COMPOSER_DRAFTS,
): string[] {
  const taleIds = listStoredDraftTaleIds();
  if (taleIds.length <= maxKept) return [];

  const ranked = taleIds
    .map((taleId, index) => {
      const raw = readStoredDraftRaw(taleId);
      // Do not clamp updatedAt here: fast sequential writes advance updatedAt
      // monotonically past Date.now() so LRU ordering stays exact.
      const parsed = raw !== null ? parseStoredDraft(raw) : null;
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
  for (const entry of ranked.slice(maxKept)) {
    removeStoredDraft(entry.taleId);
    evictedIds.push(entry.taleId);
  }
  return evictedIds;
}

function writeStoredDraft(
  taleId: string,
  draft: ComposerDraft,
  { isNewKey }: { isNewKey: boolean },
): string[] {
  const serialized = JSON.stringify(draft);
  try {
    localStorage.setItem(draftStorageKey(taleId), serialized);
    storageWarnedTaleIds.delete(taleId);
    return isNewKey ? pruneStoredDrafts(taleId, MAX_COMPOSER_DRAFTS) : [];
  } catch (error) {
    // When a brand-new key hits quota at the cap, leave room for the incoming
    // entry before retrying once.
    const maxKept = hasStoredDraftKey(taleId)
      ? MAX_COMPOSER_DRAFTS
      : Math.max(0, MAX_COMPOSER_DRAFTS - 1);
    const evictedIds = pruneStoredDrafts(taleId, maxKept);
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
      toast.warning(getStorageWarningMessage(), {
        id: STORAGE_WARNING_TOAST_ID,
      });
    }
    return evictedIds;
  }
}

function removeAllStoredDrafts(): void {
  activeSubmissionIds.clear();
  storageWarnedTaleIds.clear();
  for (const taleId of listStoredDraftTaleIds()) {
    removeStoredDraft(taleId);
  }
}

function applyFinalizedDraft(
  state: ComposerDraftStoreType,
  taleId: string,
  nextDraft: ComposerDraft,
): Partial<ComposerDraftStoreType> {
  const isNewKey = !hasOwnKey(state.drafts, taleId);
  const evictedFromStorage = writeStoredDraft(taleId, nextDraft, { isNewKey });
  let nextDrafts = cloneWithDraft(state.drafts, taleId, nextDraft);
  for (const evictedId of evictedFromStorage) {
    if (evictedId !== taleId) nextDrafts = omitDraft(nextDrafts, evictedId);
  }
  return {
    drafts: pruneDraftMap(nextDrafts, MAX_COMPOSER_DRAFTS, taleId).drafts,
  };
}

function commitPendingDraft(
  state: ComposerDraftStoreType,
  taleId: string,
  current: ComposerDraft,
): Partial<ComposerDraftStoreType> {
  if (current.pending) activeSubmissionIds.delete(current.pending.id);

  if (isDefaultDraft(current.text, current.action)) {
    removeStoredDraft(taleId);
    return { drafts: omitDraft(state.drafts, taleId) };
  }

  const nextDraft: ComposerDraft = {
    text: current.text,
    action: current.action,
    updatedAt: nextUpdatedAt(state.drafts),
  };
  writeStoredDraft(taleId, nextDraft, { isNewKey: false });
  return { drafts: cloneWithDraft(state.drafts, taleId, nextDraft) };
}

function rollbackPendingDraft(
  state: ComposerDraftStoreType,
  taleId: string,
  current: ComposerDraft,
): Partial<ComposerDraftStoreType> {
  const pending = current.pending;
  if (!pending) return state;
  activeSubmissionIds.delete(pending.id);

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
  return applyFinalizedDraft(state, taleId, restoredDraft);
}

/** Unsent composer drafts per tale, stored independently per tale across reloads and instances. */
export const useComposerDraftStore = create<ComposerDraftStoreType>()(
  (set) => ({
    drafts: loadAllStoredDrafts({ clampFuture: true }),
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
        return applyFinalizedDraft(state, taleId, nextDraft);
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
        return applyFinalizedDraft(state, taleId, nextDraft);
      }),
    beginSubmission: (taleId, submission) =>
      set((state) => {
        if (!taleId || !submission.id || !submission.text) return state;
        const current = getComposerDraft(state.drafts, taleId);
        if (current.pending) return state;

        activeSubmissionIds.add(submission.id);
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
        return applyFinalizedDraft(state, taleId, nextDraft);
      }),
    commitSubmission: (taleId, submissionId) =>
      set((state) => {
        if (!taleId || !hasOwnKey(state.drafts, taleId)) return state;
        const current = state.drafts[taleId];
        if (current.pending?.id !== submissionId) return state;
        return commitPendingDraft(state, taleId, current);
      }),
    rollbackSubmission: (taleId, submissionId) =>
      set((state) => {
        if (!taleId || !hasOwnKey(state.drafts, taleId)) return state;
        const current = state.drafts[taleId];
        if (current.pending?.id !== submissionId) return state;
        return rollbackPendingDraft(state, taleId, current);
      }),
    reconcileInterruptedSubmission: (taleId, alreadySaved) =>
      set((state) => {
        if (!taleId || !hasOwnKey(state.drafts, taleId)) return state;
        const current = state.drafts[taleId];
        if (!current.pending || activeSubmissionIds.has(current.pending.id)) {
          return state;
        }
        return alreadySaved
          ? commitPendingDraft(state, taleId, current)
          : rollbackPendingDraft(state, taleId, current);
      }),
    clearDraft: (taleId) =>
      set((state) => {
        if (!taleId) return state;
        const current = hasOwnKey(state.drafts, taleId)
          ? state.drafts[taleId]
          : undefined;
        if (current?.pending) activeSubmissionIds.delete(current.pending.id);
        removeStoredDraft(taleId);
        if (!current) return state;
        return { drafts: omitDraft(state.drafts, taleId) };
      }),
    resetDrafts: () => {
      removeAllStoredDrafts();
      set((state) =>
        Object.keys(state.drafts).length === 0 ? state : { drafts: {} },
      );
    },
    hydrateDrafts: () => {
      activeSubmissionIds.clear();
      storageWarnedTaleIds.clear();
      set({ drafts: loadAllStoredDrafts({ clampFuture: true }) });
    },
  }),
);

function syncTaleFromStorage(taleId: string): void {
  const raw = readStoredDraftRaw(taleId);
  const stored = raw !== null ? parseStoredDraft(raw) : null;

  useComposerDraftStore.setState((state) => {
    const current = hasOwnKey(state.drafts, taleId)
      ? state.drafts[taleId]
      : undefined;

    // Never drop an in-flight local submission or an unpersisted memory-only draft
    // unless storage now holds a strictly newer write.
    if (!stored) {
      if (
        !current ||
        storageWarnedTaleIds.has(taleId) ||
        (current.pending && activeSubmissionIds.has(current.pending.id))
      ) {
        return state;
      }
      storageWarnedTaleIds.delete(taleId);
      return { drafts: omitDraft(state.drafts, taleId) };
    }

    if (current && stored.updatedAt <= current.updatedAt) {
      return state;
    }

    storageWarnedTaleIds.delete(taleId);
    const nextDrafts = cloneWithDraft(state.drafts, taleId, stored);
    return {
      drafts: pruneDraftMap(nextDrafts, MAX_COMPOSER_DRAFTS, taleId).drafts,
    };
  });
}

if (
  typeof window !== "undefined" &&
  typeof window.addEventListener === "function"
) {
  window.addEventListener("storage", (event) => {
    if (event.key === null) {
      // Reconcile against current storage rather than blindly wiping newer local writes.
      const storedDrafts = loadAllStoredDrafts({ clampFuture: false });
      useComposerDraftStore.setState((state) => {
        const merged: Record<string, ComposerDraft> = {};
        for (const [taleId, draft] of Object.entries(storedDrafts)) {
          setOwnKey(merged, taleId, draft);
        }
        for (const [taleId, draft] of Object.entries(state.drafts)) {
          if (
            !hasOwnKey(merged, taleId) &&
            (storageWarnedTaleIds.has(taleId) ||
              (draft.pending && activeSubmissionIds.has(draft.pending.id)))
          ) {
            setOwnKey(merged, taleId, draft);
          }
        }
        return { drafts: pruneDraftMap(merged).drafts };
      });
      return;
    }

    if (!event.key.startsWith(COMPOSER_DRAFT_KEY_PREFIX)) return;
    const taleId = event.key.slice(COMPOSER_DRAFT_KEY_PREFIX.length);
    if (!taleId) return;
    syncTaleFromStorage(taleId);
  });
}
