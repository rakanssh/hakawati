import { getDb, type Database } from "@/services/db";
import { withTransaction } from "@/services/db/transaction";
import { Tale, TaleHead, TaleSourceMetadata } from "@/types/tale.type";
import { LogEntry } from "@/types/log.type";
import { normalizePromptComponents } from "@/lib/prompt-components";
import { detectCoverImageContentType } from "@/lib/cover-image";
import { parseJsonValue, toUint8Array } from "@/lib/repository-utils";
import { normalizeStoryCard } from "@/lib/story-card-utils";
import {
  createTaleSessionState,
  createTaleCurrentState,
  sanitizeLogEntries,
  sanitizeTurnEntries,
  TALE_SCHEMA_VERSION,
  TALE_STATE_SCHEMA_VERSION,
  type TaleCurrentState,
  type TaleSessionState,
  type TaleTurn,
} from "@/lib/tale-storage";
import { enqueueLocalOperation } from "@/lib/local-write-queue";
import {
  canApplyMemoryWrite,
  isMeaningfulTextChange,
  readMemory,
  toIndexedChapter,
  type IndexedMemoryChapter,
  type MemoryWrite,
} from "@/lib/story-memory";
import {
  GameMode,
  PromptComponent,
  PromptComponentType,
} from "@/types/context.type";
import {
  PaginatedResponse,
  TaleRow,
  TaleSessionRow,
  TaleStateRow,
  TaleTurnRow,
} from "@/types/db.type";
import { TalePackageV1, TalePackageV1Schema } from "@/types/export.type";
import { getScenario, getScenarioHead } from "./scenario.repository";
import { v4 as uuidv4 } from "uuid";

type TaleCurrentDataInput = {
  id: string;
  name: Tale["name"];
  description: Tale["description"];
  components: Tale["components"];
  storyCards: Tale["storyCards"];
  stats: Tale["stats"];
  inventory: Tale["inventory"];
  gameMode: Tale["gameMode"];
  undoStack: Tale["undoStack"];
  updatedAt?: Tale["updatedAt"];
};

type LogEntryPatch = Partial<Omit<LogEntry, "id">>;

const LEGACY_JSON_PLACEHOLDER = "[]";

export type TalePlayLoad = Omit<Tale, "log"> & {
  log: LogEntry[];
  memoryChapters: IndexedMemoryChapter[];
  totalLogCount: number;
  oldestLoadedIndex: number;
};

function getAuthorNote(components: PromptComponent[]): string {
  return (
    components.find(
      (component) => component.type === PromptComponentType.AUTHOR_NOTE,
    )?.content ?? ""
  );
}

function legacyComponentsFromRow(r: TaleRow): PromptComponent[] {
  return [
    {
      id: "legacy-plot",
      type: PromptComponentType.PLOT,
      content: r.description,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    },
    {
      id: "legacy-author-note",
      type: PromptComponentType.AUTHOR_NOTE,
      content: r.author_note,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    },
  ];
}

function legacyStateFromRow(r: TaleRow): TaleCurrentState {
  const components =
    parseJsonValue<PromptComponent[]>(r.components) ??
    legacyComponentsFromRow(r);

  return createTaleCurrentState({
    components: normalizePromptComponents(components),
    storyCards: parseJsonValue<Tale["storyCards"]>(r.story_cards) ?? [],
    stats: parseJsonValue<Tale["stats"]>(r.stats) ?? [],
    inventory: parseJsonValue<Tale["inventory"]>(r.inventory) ?? [],
  });
}

function parseStateRow(
  stateRow: TaleStateRow | null,
  fallback: TaleCurrentState,
): TaleCurrentState {
  const parsed = parseJsonValue<Partial<TaleCurrentState>>(
    stateRow?.state_json,
  );
  const gm = parsed?.gm;

  return createTaleCurrentState({
    components: Array.isArray(parsed?.components)
      ? normalizePromptComponents(parsed.components)
      : fallback.components,
    storyCards: Array.isArray(parsed?.storyCards)
      ? parsed.storyCards
      : fallback.storyCards,
    stats: Array.isArray(gm?.stats) ? gm.stats : fallback.gm.stats,
    inventory: Array.isArray(gm?.inventory)
      ? gm.inventory
      : fallback.gm.inventory,
    scratchpad:
      gm?.scratchpad && typeof gm.scratchpad === "object"
        ? gm.scratchpad
        : fallback.gm.scratchpad,
  });
}

function parseTurnEntries(row: Pick<TaleTurnRow, "entries_json">): LogEntry[] {
  const entries = parseJsonValue<LogEntry[]>(row.entries_json);
  return Array.isArray(entries) ? entries : [];
}

function toTale(
  row: TaleRow,
  state: TaleCurrentState,
  log: LogEntry[],
  undoStack: LogEntry[],
): Tale {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    thumbnail: toUint8Array(row.thumbnail_data ?? null),
    components: normalizePromptComponents(state.components),
    storyCards: state.storyCards,
    scenarioId: row.scenario_id ?? undefined,
    ...(sourceFromRow(row) ? { source: sourceFromRow(row) } : {}),
    stats: state.gm.stats,
    inventory: state.gm.inventory,
    log,
    undoStack,
    gameMode:
      row.game_mode === GameMode.STORY_TELLER
        ? GameMode.STORY_TELLER
        : GameMode.GM,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sourceFromRow(
  row: Pick<
    TaleRow,
    | "source_type"
    | "source_scenario_id"
    | "source_scenario_version_id"
    | "source_scenario_title"
  >,
): TaleSourceMetadata | undefined {
  if (
    (row.source_type !== "local" && row.source_type !== "catalog") ||
    !row.source_scenario_id
  ) {
    return undefined;
  }

  return {
    type: row.source_type,
    scenarioId: row.source_scenario_id,
    ...(row.source_scenario_version_id
      ? { scenarioVersionId: row.source_scenario_version_id }
      : {}),
    ...(row.source_scenario_title
      ? { scenarioTitle: row.source_scenario_title }
      : {}),
  };
}

function sourceColumns(source: TaleSourceMetadata | undefined) {
  return {
    sourceType: source?.type ?? null,
    sourceScenarioId: source?.scenarioId ?? null,
    sourceScenarioVersionId: source?.scenarioVersionId ?? null,
    sourceScenarioTitle: source?.scenarioTitle ?? null,
  };
}

function packageSource(input: TalePackageV1): TaleSourceMetadata | undefined {
  return input.tale.source ?? input.state.data.source;
}

async function markLinkedTaleForPush(
  db: Database,
  taleId: string,
): Promise<void> {
  await db.execute(
    `UPDATE tale_sync_state
     SET pending_status = 'push', last_error_code = NULL
     WHERE local_tale_id = ? AND pending_status <> 'conflict'`,
    [taleId],
  );
}

async function selectTaleRow(
  db: Database,
  taleId: string,
): Promise<TaleRow | null> {
  const rows = await db.select<TaleRow[]>(
    `SELECT * FROM tales WHERE id = ? LIMIT 1`,
    [taleId],
  );
  return rows?.[0] ?? null;
}

// Not SELECT *: the cover image would cross IPC on every write.
async function requireTaleRow(
  db: Database,
  taleId: string,
): Promise<Pick<TaleRow, "id" | "save_version">> {
  const rows = await db.select<Array<Pick<TaleRow, "id" | "save_version">>>(
    `SELECT id, save_version FROM tales WHERE id = ? LIMIT 1`,
    [taleId],
  );
  const row = rows?.[0];
  if (!row) throw new Error("Tale not found");
  return row;
}

async function selectStateRow(
  db: Database,
  taleId: string,
): Promise<TaleStateRow | null> {
  const rows = await db.select<TaleStateRow[]>(
    `SELECT * FROM tale_states WHERE tale_id = ? LIMIT 1`,
    [taleId],
  );
  return rows?.[0] ?? null;
}

async function hasSplitStorage(db: Database, taleId: string): Promise<boolean> {
  const rows = await db.select<Array<{ ok: number }>>(
    `SELECT 1 AS ok FROM tale_states WHERE tale_id = ? LIMIT 1`,
    [taleId],
  );
  return Boolean(rows?.[0]);
}

async function selectSessionUndoStack(
  db: Database,
  taleId: string,
  legacyRow: TaleRow,
): Promise<LogEntry[]> {
  const rows = await db.select<TaleSessionRow[]>(
    `SELECT * FROM tale_sessions WHERE tale_id = ? LIMIT 1`,
    [taleId],
  );
  return (
    parseJsonValue<LogEntry[]>(rows?.[0]?.undo_stack_json) ??
    parseJsonValue<LogEntry[]>(legacyRow.undo_stack) ??
    []
  );
}

async function selectLogCount(db: Database, taleId: string): Promise<number> {
  if (await hasSplitStorage(db, taleId)) {
    const rows = await db.select<Array<{ log_count: number }>>(
      `SELECT log_count FROM tales WHERE id = ? LIMIT 1`,
      [taleId],
    );
    return rows?.[0]?.log_count ?? 0;
  }

  const rows = await db.select<Array<{ log: string }>>(
    `SELECT log FROM tales WHERE id = ? LIMIT 1`,
    [taleId],
  );
  return parseJsonValue<LogEntry[]>(rows?.[0]?.log)?.length ?? 0;
}

async function refreshTaleLogSummary(
  db: Database,
  taleId: string,
): Promise<void> {
  const rows = await db.select<
    Array<{ log_count: number; last_log_entry_json: string | null }>
  >(
    `SELECT
       entry_start_index + entry_count AS log_count,
       json_extract(entries_json, '$[' || (entry_count - 1) || ']') AS last_log_entry_json
     FROM tale_turns
     WHERE tale_id = ?
     ORDER BY seq DESC
     LIMIT 1`,
    [taleId],
  );
  const summary = rows?.[0] ?? { log_count: 0, last_log_entry_json: null };
  await db.execute(
    `UPDATE tales
     SET log_count = ?, last_log_entry_json = ?
     WHERE id = ?`,
    [summary.log_count, summary.last_log_entry_json, taleId],
  );
}

async function selectLogEntries(
  db: Database,
  taleId: string,
  startIndex: number,
  limit: number,
): Promise<LogEntry[]> {
  if (startIndex < 0 || limit <= 0) return [];

  if (await hasSplitStorage(db, taleId)) {
    const rows = await db.select<TaleTurnRow[]>(
      `SELECT * FROM tale_turns
       WHERE tale_id = ?
         AND entry_start_index < ?
         AND (entry_start_index + entry_count) > ?
       ORDER BY seq ASC
       `,
      [taleId, startIndex + limit, startIndex],
    );
    if (rows.length === 0) return [];

    const firstEntryIndex = rows[0].entry_start_index;
    const flattened = rows.flatMap((turn) => parseTurnEntries(turn));
    const sliceStart = Math.max(0, startIndex - firstEntryIndex);
    return flattened.slice(sliceStart, sliceStart + limit);
  }

  const rows = await db.select<Array<{ log: string }>>(
    `SELECT log FROM tales WHERE id = ? LIMIT 1`,
    [taleId],
  );
  const fullLog = parseJsonValue<LogEntry[]>(rows?.[0]?.log) ?? [];
  return fullLog.slice(startIndex, startIndex + limit);
}

async function selectTurnCount(db: Database, taleId: string): Promise<number> {
  const rows = await db.select<Array<{ count: number }>>(
    `SELECT COALESCE(MAX(seq), 0) as count FROM tale_turns WHERE tale_id = ?`,
    [taleId],
  );
  return rows?.[0]?.count ?? 0;
}

// Play writes nearly always touch the newest turns.
const RECENT_TURN_LOOKUP_COUNT = 4;

async function selectTurnRowsForEntryIds(
  db: Database,
  taleId: string,
  entryIds: string[],
): Promise<TaleTurnRow[]> {
  const uniqueEntryIds = Array.from(new Set(entryIds));
  if (uniqueEntryIds.length === 0) return [];

  const placeholders = uniqueEntryIds.map(() => "?").join(", ");
  const selectTurnsContainingEntries = (turns: string, params: unknown[]) =>
    db.select<TaleTurnRow[]>(
      `SELECT DISTINCT tt.*
       FROM ${turns} tt, json_each(tt.entries_json) entry
       WHERE json_extract(entry.value, '$.id') IN (${placeholders})
       ORDER BY tt.seq ASC`,
      [...params, ...uniqueEntryIds],
    );

  const recentRows = await selectTurnsContainingEntries(
    `(SELECT * FROM tale_turns WHERE tale_id = ? ORDER BY seq DESC LIMIT ?)`,
    [taleId, RECENT_TURN_LOOKUP_COUNT],
  );
  const recentEntryIds = new Set(
    recentRows.flatMap((row) => parseTurnEntries(row).map((entry) => entry.id)),
  );
  if (uniqueEntryIds.every((entryId) => recentEntryIds.has(entryId))) {
    return recentRows;
  }

  return selectTurnsContainingEntries(
    `(SELECT * FROM tale_turns WHERE tale_id = ?)`,
    [taleId],
  );
}

// Seqs are negated first because SQLite checks UNIQUE(tale_id, seq) per row.
async function shiftTurnsAfter(
  db: Database,
  taleId: string,
  afterSeq: number,
  seqDelta: number,
  entryDelta: number,
): Promise<void> {
  if (seqDelta === 0) {
    if (entryDelta === 0) return;
    await db.execute(
      `UPDATE tale_turns
       SET entry_start_index = entry_start_index + ?
       WHERE tale_id = ? AND seq > ?`,
      [entryDelta, taleId, afterSeq],
    );
    return;
  }

  await db.execute(
    `UPDATE tale_turns
     SET seq = -(seq + ?), entry_start_index = entry_start_index + ?
     WHERE tale_id = ? AND seq > ?`,
    [seqDelta, entryDelta, taleId, afterSeq],
  );
  await db.execute(
    `UPDATE tale_turns SET seq = -seq WHERE tale_id = ? AND seq < 0`,
    [taleId],
  );
}

async function insertTurn(
  db: Database,
  taleId: string,
  turn: Pick<TaleTurn, "entries" | "createdAt"> & Partial<Pick<TaleTurn, "id">>,
  seq: number,
  entryStartIndex: number,
  timestamp: number,
): Promise<number> {
  const entries = sanitizeTurnEntries(turn.entries);
  const createdAt = turn.createdAt ?? timestamp;
  await db.execute(
    `INSERT INTO tale_turns (
       id,
       tale_id,
       seq,
       entries_json,
       entry_start_index,
       entry_count,
       created_at,
       updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      turn.id ?? uuidv4(),
      taleId,
      seq,
      JSON.stringify(entries),
      entryStartIndex,
      entries.length,
      createdAt,
      timestamp,
    ],
  );
  return entries.length;
}

async function insertTurns(
  db: Database,
  taleId: string,
  turns: Array<
    Pick<TaleTurn, "entries" | "createdAt"> & Partial<Pick<TaleTurn, "id">>
  >,
  startSeq: number,
  startEntryIndex: number,
  timestamp: number,
): Promise<void> {
  let seq = startSeq;
  let entryStartIndex = startEntryIndex;
  for (const turn of turns) {
    const entryCount = await insertTurn(
      db,
      taleId,
      turn,
      seq,
      entryStartIndex,
      timestamp,
    );
    seq += 1;
    entryStartIndex += entryCount;
  }
}

async function insertFlatEntryTurns(
  db: Database,
  taleId: string,
  entries: LogEntry[],
  timestamp: number,
): Promise<void> {
  await insertTurns(
    db,
    taleId,
    sanitizeLogEntries(entries).map((entry, index) => ({
      entries: [entry],
      createdAt: timestamp + index,
    })),
    1,
    0,
    timestamp,
  );
}

async function replaceState(
  db: Database,
  taleId: string,
  state: TaleCurrentState,
  timestamp: number,
): Promise<void> {
  await db.execute(
    `INSERT INTO tale_states (tale_id, state_json, state_schema_version, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(tale_id) DO UPDATE SET
       state_json = excluded.state_json,
       state_schema_version = excluded.state_schema_version,
       updated_at = excluded.updated_at`,
    [taleId, JSON.stringify(state), TALE_STATE_SCHEMA_VERSION, timestamp],
  );
}

async function replaceSession(
  db: Database,
  taleId: string,
  session: TaleSessionState,
  timestamp: number,
): Promise<void> {
  await db.execute(
    `INSERT INTO tale_sessions (tale_id, undo_stack_json, editor_state_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(tale_id) DO UPDATE SET
       undo_stack_json = excluded.undo_stack_json,
       editor_state_json = excluded.editor_state_json,
       updated_at = excluded.updated_at`,
    [
      taleId,
      JSON.stringify(sanitizeLogEntries(session.undoStack)),
      JSON.stringify(session.editorState),
      timestamp,
    ],
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.slice(i, i + chunkSize));
  }
  return globalThis.btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = globalThis.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function prepareTalePackageWrite(input: TalePackageV1) {
  const payload = TalePackageV1Schema.parse(input) as TalePackageV1;
  const turnIds = new Set<string>();
  const entryIds = new Set<string>();
  const assetIds = new Set<string>();

  for (const asset of payload.assets) {
    if (assetIds.has(asset.id)) {
      throw new Error("Tale package assets must have unique ids");
    }
    assetIds.add(asset.id);
  }

  if (
    payload.tale.thumbnailAssetId &&
    !assetIds.has(payload.tale.thumbnailAssetId)
  ) {
    throw new Error("Tale package thumbnail asset is missing");
  }

  payload.turns.forEach((turn, index) => {
    if (turn.seq !== index + 1) {
      throw new Error("Tale package turns must be contiguous from sequence 1");
    }
    if (turnIds.has(turn.id)) {
      throw new Error("Tale package turns must have unique ids");
    }
    turnIds.add(turn.id);

    const cleanEntries = sanitizeTurnEntries(turn.entries);
    for (const entry of cleanEntries) {
      if (entryIds.has(entry.id)) {
        throw new Error("Tale package log entries must have unique ids");
      }
      entryIds.add(entry.id);
    }
  });

  const thumbnailAsset = payload.assets.find(
    (asset) => asset.id === payload.tale.thumbnailAssetId,
  );
  const state = createTaleCurrentState({
    components: normalizePromptComponents(payload.state.data.components),
    storyCards: payload.state.data.storyCards.map(normalizeStoryCard),
    stats: payload.state.data.gm.stats.map((stat) => ({
      ...stat,
      range: [stat.range[0] ?? 0, stat.range[1] ?? 100],
    })),
    inventory: payload.state.data.gm.inventory,
    scratchpad: payload.state.data.gm.scratchpad,
  });

  return {
    payload,
    thumbnail: thumbnailAsset ? base64ToBytes(thumbnailAsset.dataBase64) : null,
    state,
    turns: payload.turns.map((turn) => ({
      entries: turn.entries,
      createdAt: turn.createdAt,
    })),
  };
}

// Create once with scenario; later updates do not require scenarioId.
export async function createTale(input: {
  scenarioId?: string;
  source?: TaleSourceMetadata;
  name: Tale["name"];
  description: Tale["description"];
  thumbnail?: Uint8Array | null;
  components: Tale["components"];
  storyCards: Tale["storyCards"];
  stats: Tale["stats"];
  inventory: Tale["inventory"];
  log: Tale["log"];
  gameMode: Tale["gameMode"];
  undoStack: Tale["undoStack"];
}): Promise<string> {
  const id = uuidv4();
  const now = Date.now();

  let scenarioId: string | undefined = undefined;
  let scenarioTitle: string | undefined;
  if (input.scenarioId) {
    const scenario = await getScenario(input.scenarioId);
    scenarioId = scenario ? input.scenarioId : undefined;
    scenarioTitle = scenario?.name;
  }

  const components = normalizePromptComponents(input.components);
  const log = sanitizeLogEntries(input.log);
  const undoStack = sanitizeLogEntries(input.undoStack);
  const metadata = {
    name: input.name,
    description: input.description,
    thumbnail: input.thumbnail ?? null,
    authorNote: getAuthorNote(components),
    scenarioId: scenarioId ?? null,
    source:
      input.source ??
      (scenarioId
        ? ({
            type: "local",
            scenarioId,
            ...(scenarioTitle ? { scenarioTitle } : {}),
          } satisfies TaleSourceMetadata)
        : undefined),
    gameMode: input.gameMode,
  };
  const source = sourceColumns(metadata.source);

  await enqueueLocalOperation(async () => {
    const db = await getDb();
    await withTransaction(db, async (db) => {
      await db.execute(
        `INSERT INTO tales (
        id,
        name,
        description,
        thumbnail_data,
        author_note,
        components,
        story_cards,
        scenario_id,
        source_type,
        source_scenario_id,
        source_scenario_version_id,
        source_scenario_title,
        stats,
        inventory,
        log,
        game_mode,
        undo_stack,
        save_version,
        schema_version,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          metadata.name,
          metadata.description,
          metadata.thumbnail,
          metadata.authorNote,
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          metadata.scenarioId,
          source.sourceType,
          source.sourceScenarioId,
          source.sourceScenarioVersionId,
          source.sourceScenarioTitle,
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          metadata.gameMode,
          LEGACY_JSON_PLACEHOLDER,
          1,
          TALE_SCHEMA_VERSION,
          now,
          now,
        ],
      );

      await replaceState(
        db,
        id,
        createTaleCurrentState({
          components,
          storyCards: input.storyCards,
          stats: input.stats,
          inventory: input.inventory,
        }),
        now,
      );
      await insertFlatEntryTurns(db, id, log, now);
      await refreshTaleLogSummary(db, id);
      await replaceSession(db, id, createTaleSessionState({ undoStack }), now);
    });
  });

  return id;
}

export async function replaceCurrentState(
  taleId: string,
  state: TaleCurrentState,
  session?: TaleSessionState,
): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      await replaceState(db, taleId, state, now);
      if (session) {
        await replaceSession(db, taleId, session, now);
      }
      await db.execute(
        `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
        [now, taleId],
      );
    });
  });
}

export async function appendTurn(
  taleId: string,
  turn: Pick<TaleTurn, "entries" | "createdAt">,
  state: TaleCurrentState,
  session: TaleSessionState,
): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      const nextSeq = (await selectTurnCount(db, taleId)) + 1;
      const entryStartIndex = await selectLogCount(db, taleId);
      await insertTurn(db, taleId, turn, nextSeq, entryStartIndex, now);
      await refreshTaleLogSummary(db, taleId);
      await replaceState(db, taleId, state, now);
      await replaceSession(db, taleId, session, now);
      await db.execute(
        `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
        [now, taleId],
      );
    });
  });
}

export async function replaceTurns(
  taleId: string,
  turns: TaleTurn[],
): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      await db.execute(`DELETE FROM tale_turns WHERE tale_id = ?`, [taleId]);
      await insertTurns(db, taleId, turns, 1, 0, now);
      await refreshTaleLogSummary(db, taleId);
      await db.execute(
        `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
        [now, taleId],
      );
    });
  });
}

export async function replaceTurnContainingEntries(
  taleId: string,
  entryIds: string[],
  turn: Pick<TaleTurn, "entries" | "createdAt">,
  state: TaleCurrentState,
  session: TaleSessionState,
): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      const requestedEntryIds = Array.from(new Set(entryIds));
      if (requestedEntryIds.length === 0) {
        throw new Error("Cannot replace tale turn without entry anchors");
      }

      const rows = await selectTurnRowsForEntryIds(
        db,
        taleId,
        requestedEntryIds,
      );
      if (rows.length === 0) throw new Error("Tale turn not found");

      const foundEntryIds = new Set(
        rows.flatMap((row) =>
          parseTurnEntries(row)
            .filter((entry) => requestedEntryIds.includes(entry.id))
            .map((entry) => entry.id),
        ),
      );
      const missingEntryIds = requestedEntryIds.filter(
        (entryId) => !foundEntryIds.has(entryId),
      );
      if (missingEntryIds.length > 0) {
        throw new Error("Tale turn not found for all requested entries");
      }

      const firstSeq = Math.min(...rows.map((row) => row.seq));
      const lastSeq = Math.max(...rows.map((row) => row.seq));
      const spanRows = await db.select<TaleTurnRow[]>(
        `SELECT * FROM tale_turns
         WHERE tale_id = ? AND seq BETWEEN ? AND ?
         ORDER BY seq ASC`,
        [taleId, firstSeq, lastSeq],
      );
      const matchedRowIds = new Set(rows.map((row) => row.id));
      const expectedSpanLength = lastSeq - firstSeq + 1;
      const isExactContiguousSpan =
        spanRows.length === expectedSpanLength &&
        spanRows.length === rows.length &&
        spanRows.every((row) => matchedRowIds.has(row.id));
      if (!isExactContiguousSpan) {
        throw new Error("Cannot replace a non-contiguous tale turn span");
      }

      const firstRow = spanRows[0];
      const replacedEntryCount = spanRows.reduce(
        (count, row) => count + row.entry_count,
        0,
      );

      await db.execute(
        `DELETE FROM tale_turns WHERE tale_id = ? AND seq BETWEEN ? AND ?`,
        [taleId, firstSeq, lastSeq],
      );
      const entryCount = await insertTurn(
        db,
        taleId,
        turn,
        firstSeq,
        firstRow.entry_start_index,
        now,
      );
      await shiftTurnsAfter(
        db,
        taleId,
        lastSeq,
        firstSeq - lastSeq,
        entryCount - replacedEntryCount,
      );
      await refreshTaleLogSummary(db, taleId);
      await replaceState(db, taleId, state, now);
      await replaceSession(db, taleId, session, now);
      await db.execute(
        `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
        [now, taleId],
      );
    });
  });
}

export async function trimLogToEntryCount(
  taleId: string,
  entryCount: number,
  state: TaleCurrentState,
  session: TaleSessionState,
): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    const nextEntryCount = Math.max(0, entryCount);

    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      const currentCount = await selectLogCount(db, taleId);
      if (nextEntryCount < currentCount) {
        const partialRows = await db.select<TaleTurnRow[]>(
          `SELECT *
           FROM tale_turns
           WHERE tale_id = ?
             AND entry_start_index < ?
             AND (entry_start_index + entry_count) > ?
           ORDER BY seq ASC
           LIMIT 1`,
          [taleId, nextEntryCount, nextEntryCount],
        );
        const partialRow = partialRows?.[0];

        await db.execute(
          `DELETE FROM tale_turns WHERE tale_id = ? AND entry_start_index >= ?`,
          [taleId, nextEntryCount],
        );

        if (partialRow) {
          const keepCount = nextEntryCount - partialRow.entry_start_index;
          if (keepCount <= 0) {
            await db.execute(`DELETE FROM tale_turns WHERE id = ?`, [
              partialRow.id,
            ]);
          } else {
            const entries = sanitizeTurnEntries(
              parseTurnEntries(partialRow).slice(0, keepCount),
            );
            await db.execute(
              `UPDATE tale_turns
               SET entries_json = ?, entry_count = ?, updated_at = ?
               WHERE id = ?`,
              [JSON.stringify(entries), entries.length, now, partialRow.id],
            );
          }
        }
      }

      await refreshTaleLogSummary(db, taleId);
      await replaceState(db, taleId, state, now);
      await replaceSession(db, taleId, session, now);
      await db.execute(
        `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
        [now, taleId],
      );
    });
  });
}

export async function updateLogEntry(
  taleId: string,
  entryId: string,
  patch: LogEntryPatch,
  state?: TaleCurrentState,
  session?: TaleSessionState,
): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      const rows = await selectTurnRowsForEntryIds(db, taleId, [entryId]);
      const row = rows[0];
      if (!row) throw new Error("Tale log entry not found");

      const parsedEntries = parseTurnEntries(row);
      const editedOffset = parsedEntries.findIndex(
        (entry) => entry.id === entryId,
      );
      const previousEntry =
        editedOffset >= 0 ? parsedEntries[editedOffset] : undefined;
      const textChanged =
        previousEntry !== undefined &&
        isMeaningfulTextChange(previousEntry.text, patch.text);

      const entries = sanitizeTurnEntries(
        parsedEntries.map((entry) =>
          entry.id === entryId ? { ...entry, ...patch } : entry,
        ),
      );
      await db.execute(
        `UPDATE tale_turns
         SET entries_json = ?, entry_count = ?, updated_at = ?
         WHERE id = ?`,
        [JSON.stringify(entries), entries.length, now, row.id],
      );
      if (textChanged && !("memory" in patch) && editedOffset >= 0) {
        await markEnclosingChapterStaleInTx(
          db,
          taleId,
          row.entry_start_index + editedOffset,
          now,
        );
      }
      await refreshTaleLogSummary(db, taleId);

      if (state) {
        await replaceState(db, taleId, state, now);
      }
      if (session) {
        await replaceSession(db, taleId, session, now);
      }
      await db.execute(
        `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
        [now, taleId],
      );
    });
  });
}

export async function replaceLogEntryInTurn(
  taleId: string,
  entryId: string,
  replacementEntry: LogEntry,
  state: TaleCurrentState,
  session: TaleSessionState,
): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      const rows = await selectTurnRowsForEntryIds(db, taleId, [entryId]);
      if (rows.length !== 1) {
        throw new Error("Tale log entry turn not found");
      }

      const row = rows[0];
      const rowEntries = parseTurnEntries(row);
      const matchingEntries = rowEntries.filter(
        (entry) => entry.id === entryId,
      );
      if (matchingEntries.length !== 1) {
        throw new Error("Tale log entry is not unique within its turn");
      }

      const cleanReplacement = sanitizeLogEntries([replacementEntry])[0];
      const entries = sanitizeTurnEntries(
        rowEntries.map((entry) =>
          entry.id === entryId ? cleanReplacement : entry,
        ),
      );
      await db.execute(
        `UPDATE tale_turns
         SET entries_json = ?, entry_count = ?, updated_at = ?
         WHERE id = ?`,
        [JSON.stringify(entries), entries.length, now, row.id],
      );
      await refreshTaleLogSummary(db, taleId);
      await replaceState(db, taleId, state, now);
      await replaceSession(db, taleId, session, now);
      await db.execute(
        `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
        [now, taleId],
      );
    });
  });
}

async function selectTurnRowsForMemoryWrites(
  db: Database,
  taleId: string,
  entryIds: string[],
  indexRange?: readonly [number, number],
): Promise<TaleTurnRow[]> {
  if (!indexRange) return selectTurnRowsForEntryIds(db, taleId, entryIds);

  const rows = await db.select<TaleTurnRow[]>(
    `SELECT * FROM tale_turns
     WHERE tale_id = ?
       AND entry_start_index <= ?
       AND (entry_start_index + entry_count) > ?
     ORDER BY seq ASC`,
    [taleId, indexRange[1], indexRange[0]],
  );
  const found = new Set(
    rows.flatMap((row) => parseTurnEntries(row).map((entry) => entry.id)),
  );
  const missing = entryIds.filter((id) => !found.has(id));
  if (missing.length === 0) return rows;

  const seen = new Set(rows.map((row) => row.id));
  const extra = await selectTurnRowsForEntryIds(db, taleId, missing);
  return [...rows, ...extra.filter((row) => !seen.has(row.id))];
}

function applyMemoryToEntry(
  entry: LogEntry,
  next: MemoryWrite["next"],
): LogEntry {
  if (next === undefined) {
    const { memory: _omit, ...rest } = entry;
    return rest;
  }
  return { ...entry, memory: next };
}

async function selectStoryMemoryChapters(
  db: Database,
  taleId: string,
): Promise<IndexedMemoryChapter[]> {
  if (!(await hasSplitStorage(db, taleId))) {
    const rows = await db.select<Array<{ log: string }>>(
      `SELECT log FROM tales WHERE id = ? LIMIT 1`,
      [taleId],
    );
    const fullLog = parseJsonValue<LogEntry[]>(rows?.[0]?.log) ?? [];
    const indexById = new Map<string, number>();
    fullLog.forEach((entry, index) => indexById.set(entry.id, index));
    const chapters: IndexedMemoryChapter[] = [];
    for (let index = 0; index < fullLog.length; index += 1) {
      const memory = readMemory(fullLog[index]);
      if (!memory) continue;
      const prev = chapters.at(-1);
      const resolvedStart = indexById.get(memory.fromId);
      const startIndex =
        resolvedStart !== undefined
          ? Math.min(resolvedStart, index)
          : prev
            ? Math.min(prev.endIndex + 1, index)
            : 0;
      chapters.push(
        toIndexedChapter(fullLog[index].id, index, startIndex, memory),
      );
    }
    return chapters;
  }

  const rows = await db.select<
    Array<{ entry_index: number; id: string; memory: string | null }>
  >(
    `WITH candidate_turns AS MATERIALIZED (
       SELECT entry_start_index, entries_json
       FROM tale_turns
       WHERE tale_id = ?
         AND instr(entries_json, '"memory"') > 0
     )
     SELECT tt.entry_start_index + CAST(entry.key AS INTEGER) AS entry_index,
            json_extract(entry.value, '$.id') AS id,
            json_extract(entry.value, '$.memory') AS memory
     FROM candidate_turns tt, json_each(tt.entries_json) entry
     WHERE json_type(entry.value, '$.memory') = 'object'
     ORDER BY entry_index ASC`,
    [taleId],
  );

  const parsed = rows.flatMap((row) => {
    const memory = readMemory({
      memory: row.memory ? parseJsonValue<unknown>(row.memory) : undefined,
    });
    return memory && row.id
      ? [{ endIndex: Number(row.entry_index), endEntryId: row.id, memory }]
      : [];
  });
  if (parsed.length === 0) return [];

  const fromIds = [...new Set(parsed.map((item) => item.memory.fromId))];
  const startRows = await db.select<Array<{ entry_index: number; id: string }>>(
    `SELECT tt.entry_start_index + CAST(entry.key AS INTEGER) AS entry_index,
            json_extract(entry.value, '$.id') AS id
     FROM tale_turns tt, json_each(tt.entries_json) entry
     WHERE tt.tale_id = ?
       AND json_extract(entry.value, '$.id') IN (SELECT value FROM json_each(?))`,
    [taleId, JSON.stringify(fromIds)],
  );
  const startIndexById = new Map(
    startRows.map((row) => [row.id, Number(row.entry_index)]),
  );

  const chapters: IndexedMemoryChapter[] = [];
  for (const item of parsed) {
    const prev = chapters.at(-1);
    const resolvedStart = startIndexById.get(item.memory.fromId);
    const startIndex =
      resolvedStart !== undefined
        ? Math.min(resolvedStart, item.endIndex)
        : prev
          ? Math.min(prev.endIndex + 1, item.endIndex)
          : 0;
    chapters.push(
      toIndexedChapter(item.endEntryId, item.endIndex, startIndex, item.memory),
    );
  }
  return chapters;
}

async function markChapterStaleByIdInTx(
  db: Database,
  taleId: string,
  endEntryId: string,
  now: number,
  fromIdOverride?: string,
): Promise<boolean> {
  const [row] = await selectTurnRowsForEntryIds(db, taleId, [endEntryId]);
  if (!row) return false;
  let changed = false;
  const entries = parseTurnEntries(row).map((entry) => {
    if (entry.id !== endEntryId) return entry;
    const memory = readMemory(entry);
    if (!memory) return entry;
    const nextFromId = fromIdOverride ?? memory.fromId;
    if (memory.stale && nextFromId === memory.fromId) return entry;
    changed = true;
    return {
      ...entry,
      memory: { ...memory, fromId: nextFromId, stale: true },
    };
  });
  if (!changed) return false;
  await db.execute(
    `UPDATE tale_turns SET entries_json = ?, updated_at = ? WHERE id = ?`,
    [JSON.stringify(sanitizeTurnEntries(entries)), now, row.id],
  );
  return true;
}

async function markEnclosingChapterStaleInTx(
  db: Database,
  taleId: string,
  entryIndex: number,
  now: number,
): Promise<string | null> {
  // Only inspect turns at or after entryIndex so editing near the tail stays O(1).
  const [candidate] = await db.select<
    Array<{ entry_index: number; id: string; memory: string | null }>
  >(
    `WITH after_turns AS MATERIALIZED (
       SELECT entry_start_index, entries_json
       FROM tale_turns
       WHERE tale_id = ?
         AND (entry_start_index + entry_count) > ?
         AND instr(entries_json, '"memory"') > 0
       ORDER BY entry_start_index ASC
     )
     SELECT tt.entry_start_index + CAST(entry.key AS INTEGER) AS entry_index,
            json_extract(entry.value, '$.id') AS id,
            json_extract(entry.value, '$.memory') AS memory
     FROM after_turns tt, json_each(tt.entries_json) entry
     WHERE (tt.entry_start_index + CAST(entry.key AS INTEGER)) >= ?
       AND json_type(entry.value, '$.memory') = 'object'
     ORDER BY entry_index ASC
     LIMIT 1`,
    [taleId, entryIndex, entryIndex],
  );
  if (!candidate?.id || !candidate.memory) return null;
  const memory = readMemory({
    memory: parseJsonValue<unknown>(candidate.memory),
  });
  if (!memory) return null;
  if (memory.stale) return candidate.id;

  const [startRow] = await db.select<Array<{ entry_index: number }>>(
    `WITH matching_turns AS MATERIALIZED (
       SELECT entry_start_index, entries_json
       FROM tale_turns
       WHERE tale_id = ?
         AND entry_start_index <= ?
         AND instr(entries_json, ?) > 0
     )
     SELECT tt.entry_start_index + CAST(entry.key AS INTEGER) AS entry_index
     FROM matching_turns tt, json_each(tt.entries_json) entry
     WHERE json_extract(entry.value, '$.id') = ?
     LIMIT 1`,
    [taleId, Number(candidate.entry_index), memory.fromId, memory.fromId],
  );
  if (startRow && Number(startRow.entry_index) > entryIndex) {
    return null;
  }
  await markChapterStaleByIdInTx(db, taleId, candidate.id, now);
  return candidate.id;
}

export async function getStoryMemoryChapters(
  taleId: string,
): Promise<IndexedMemoryChapter[]> {
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    return selectStoryMemoryChapters(db, taleId);
  });
}

export async function applyStoryMemoryWrites(
  taleId: string,
  writes: MemoryWrite[],
  options: {
    canWrite?: () => boolean;
    indexRange?: readonly [number, number];
  } = {},
): Promise<string[]> {
  if (writes.length === 0) return [];
  return enqueueLocalOperation(async () => {
    if (options.canWrite && !options.canWrite()) return [];
    const db = await getDb();
    const now = Date.now();
    return withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      const pending = new Map(writes.map((write) => [write.entryId, write]));
      const rows = await selectTurnRowsForMemoryWrites(
        db,
        taleId,
        [...pending.keys()],
        options.indexRange,
      );

      const applied: string[] = [];
      for (const row of rows) {
        let changed = false;
        const entries = parseTurnEntries(row).map((entry) => {
          const write = pending.get(entry.id);
          if (!write || !canApplyMemoryWrite(entry, write)) return entry;
          pending.delete(entry.id);
          applied.push(entry.id);
          changed = true;
          return applyMemoryToEntry(entry, write.next);
        });
        if (!changed) continue;
        await db.execute(
          `UPDATE tale_turns SET entries_json = ?, updated_at = ? WHERE id = ?`,
          [JSON.stringify(sanitizeTurnEntries(entries)), now, row.id],
        );
      }

      if (applied.length > 0) {
        await markLinkedTaleForPush(db, taleId);
        await db.execute(
          `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
          [now, taleId],
        );
      }
      return applied;
    });
  });
}

export async function updateTaleCurrentData(
  input: TaleCurrentDataInput,
): Promise<void> {
  const now = input.updatedAt ?? Date.now();
  const components = normalizePromptComponents(input.components);
  const state = createTaleCurrentState({
    components,
    storyCards: input.storyCards,
    stats: input.stats,
    inventory: input.inventory,
  });

  await enqueueLocalOperation(async () => {
    const db = await getDb();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, input.id);
      await markLinkedTaleForPush(db, input.id);
      await db.execute(
        `UPDATE tales SET
           name = ?,
           description = ?,
           author_note = ?,
           game_mode = ?,
           updated_at = ?,
           save_version = save_version + 1
         WHERE id = ?`,
        [
          input.name,
          input.description,
          getAuthorNote(components),
          input.gameMode,
          now,
          input.id,
        ],
      );
      await replaceState(db, input.id, state, now);
      await replaceSession(
        db,
        input.id,
        createTaleSessionState({ undoStack: input.undoStack }),
        now,
      );
    });
  });
}

export async function getCurrentState(
  taleId: string,
): Promise<TaleCurrentState | null> {
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    const row = await selectTaleRow(db, taleId);
    if (!row) return null;
    return parseStateRow(
      await selectStateRow(db, taleId),
      legacyStateFromRow(row),
    );
  });
}

async function selectTaleAggregate(
  db: Database,
  id: string,
  options: { logStart?: number; logLimit?: number } = {},
): Promise<Tale | null> {
  const row = await selectTaleRow(db, id);
  if (!row) return null;

  const state = parseStateRow(
    await selectStateRow(db, id),
    legacyStateFromRow(row),
  );
  const log =
    options.logStart !== undefined && options.logLimit !== undefined
      ? await selectLogEntries(db, id, options.logStart, options.logLimit)
      : await selectLogEntries(db, id, 0, await selectLogCount(db, id));
  const undoStack = await selectSessionUndoStack(db, id, row);

  return toTale(row, state, log, undoStack);
}

async function selectTalePlayLoad(
  db: Database,
  id: string,
  options: { logStart: number; logLimit: number },
): Promise<TalePlayLoad | null> {
  const row = await selectTaleRow(db, id);
  if (!row) return null;

  const totalLogCount = await selectLogCount(db, id);
  const startIndex = Math.max(0, Math.min(options.logStart, totalLogCount));
  const logLimit = Math.max(0, options.logLimit);
  const state = parseStateRow(
    await selectStateRow(db, id),
    legacyStateFromRow(row),
  );
  const log = await selectLogEntries(db, id, startIndex, logLimit);
  const memoryChapters = await selectStoryMemoryChapters(db, id);
  const undoStack = await selectSessionUndoStack(db, id, row);

  return {
    ...toTale(row, state, log, undoStack),
    memoryChapters,
    totalLogCount,
    oldestLoadedIndex: startIndex,
  };
}

export async function getTale(id: string): Promise<Tale | null> {
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    return selectTaleAggregate(db, id);
  });
}

export async function getTaleSaveVersion(taleId: string): Promise<number> {
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    const row = await requireTaleRow(db, taleId);
    return Number(row.save_version ?? 1);
  });
}

export async function taleExists(id: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select<Array<{ id: string }>>(
    `SELECT id FROM tales WHERE id = ? LIMIT 1`,
    [id],
  );
  return Boolean(rows?.length);
}

export async function getTalePlayLoad(
  id: string,
  options: { logStart?: number; logLimit: number },
): Promise<TalePlayLoad | null> {
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    if (options.logStart !== undefined) {
      return selectTalePlayLoad(db, id, {
        logStart: options.logStart,
        logLimit: options.logLimit,
      });
    }

    const totalLogCount = await selectLogCount(db, id);
    return selectTalePlayLoad(db, id, {
      logStart: Math.max(0, totalLogCount - options.logLimit),
      logLimit: options.logLimit,
    });
  });
}

type TaleHeadRow = {
  id: string;
  name: string;
  description: string;
  thumbnail_data?: Uint8Array | null;
  created_at: number;
  scenario_id: string | null;
  source_type: "local" | "catalog" | null;
  source_scenario_id: string | null;
  source_scenario_version_id: string | null;
  source_scenario_title: string | null;
  updated_at: number;
  log_count: number;
  last_log_entry: string | null;
};

async function mapTaleHeadRow(r: TaleHeadRow): Promise<TaleHead> {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    thumbnail: toUint8Array(r.thumbnail_data ?? null),
    logCount: r.log_count,
    lastLogEntry: parseJsonValue<LogEntry>(r.last_log_entry),
    createdAt: r.created_at,
    scenarioId: r.scenario_id,
    ...(sourceFromRow(r) ? { source: sourceFromRow(r) } : {}),
    updatedAt: r.updated_at,
    ...(r.scenario_id
      ? { scenarioHead: await getScenarioHead(r.scenario_id) }
      : { scenarioHead: undefined }),
  };
}

function taleHeadSelect(whereClause = ""): string {
  return `SELECT
      t.id,
      t.name,
      t.description,
      t.thumbnail_data,
      t.created_at,
      t.scenario_id,
      t.source_type,
      t.source_scenario_id,
      t.source_scenario_version_id,
      t.source_scenario_title,
      t.updated_at,
      CASE
        WHEN ts.tale_id IS NULL AND json_valid(t.log)
          THEN COALESCE(json_array_length(t.log), 0)
        WHEN ts.tale_id IS NULL THEN 0
        ELSE COALESCE(t.log_count, 0)
      END AS log_count,
      CASE
        WHEN ts.tale_id IS NULL
          AND json_valid(t.log)
          AND json_array_length(t.log) > 0
          THEN json_extract(t.log, '$[' || (json_array_length(t.log) - 1) || ']')
        WHEN ts.tale_id IS NOT NULL
          THEN t.last_log_entry_json
        ELSE NULL
      END AS last_log_entry
    FROM tales t
    LEFT JOIN tale_states ts ON ts.tale_id = t.id
    ${whereClause}`;
}

export async function getTales(
  page: number,
  limit: number,
  query?: string,
): Promise<PaginatedResponse<TaleHead>> {
  const search = query?.trim().toLowerCase();
  const where = search
    ? `WHERE instr(lower(t.name), ?) > 0 OR instr(lower(COALESCE(t.description, '')), ?) > 0`
    : "";
  const params = search ? [search, search] : [];
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    const rows = await db.select<TaleHeadRow[]>(
      `${taleHeadSelect(where)}
      ORDER BY t.updated_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit],
    );
    const countRows = await db.select<Array<{ count: number }>>(
      `SELECT COUNT(*) as count FROM tales t ${where}`,
      params,
    );
    const total = countRows?.[0]?.count ?? 0;
    const data: TaleHead[] = [];
    for (const row of rows) {
      data.push(await mapTaleHeadRow(row));
    }
    return {
      data,
      total,
      page,
      limit,
    };
  });
}

export async function getTaleHeads(ids: string[]): Promise<TaleHead[]> {
  if (!ids.length) return [];
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    const rows = await db.select<TaleHeadRow[]>(
      taleHeadSelect(`WHERE t.id IN (SELECT value FROM json_each(?))`),
      [JSON.stringify(ids)],
    );
    const heads: TaleHead[] = [];
    for (const row of rows) heads.push(await mapTaleHeadRow(row));
    return heads;
  });
}

export async function deleteTale(id: string): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    await withTransaction(db, async (db) => {
      await db.execute(`DELETE FROM tale_sessions WHERE tale_id = ?`, [id]);
      await db.execute(`DELETE FROM tale_turns WHERE tale_id = ?`, [id]);
      await db.execute(`DELETE FROM tale_states WHERE tale_id = ?`, [id]);
      await db.execute(`DELETE FROM tales WHERE id = ?`, [id]);
    });
  });
}

export async function linkTaleToScenario(
  taleId: string,
  scenarioId: string,
): Promise<void> {
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    await withTransaction(db, async (db) => {
      await markLinkedTaleForPush(db, taleId);
      await db.execute(
        `UPDATE tales
         SET scenario_id = ?,
             source_type = 'local',
             source_scenario_id = ?,
             source_scenario_version_id = NULL,
             source_scenario_title = (SELECT name FROM scenarios WHERE id = ?),
             updated_at = ?,
             save_version = save_version + 1
         WHERE id = ?`,
        [scenarioId, scenarioId, scenarioId, Date.now(), taleId],
      );
    });
  });
}

export async function getLogEntries(
  taleId: string,
  startIndex: number,
  limit: number,
): Promise<LogEntry[]> {
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    return selectLogEntries(db, taleId, startIndex, limit);
  });
}

async function finishLogSplice(
  db: Database,
  taleId: string,
  now: number,
  session?: TaleSessionState,
): Promise<void> {
  await refreshTaleLogSummary(db, taleId);
  if (session) await replaceSession(db, taleId, session, now);
  await db.execute(
    `UPDATE tales SET updated_at = ?, save_version = save_version + 1 WHERE id = ?`,
    [now, taleId],
  );
}

export async function deleteLogEntries(
  taleId: string,
  entryIds: string[],
  session?: TaleSessionState,
): Promise<void> {
  const ids = new Set(entryIds);
  if (ids.size === 0) return;
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      const rows = await selectTurnRowsForEntryIds(db, taleId, [...ids]);
      const found = new Set(
        rows.flatMap((row) => parseTurnEntries(row).map((entry) => entry.id)),
      );
      if ([...ids].some((id) => !found.has(id)))
        throw new Error("Tale log entry not found");

      const preChapters = await selectStoryMemoryChapters(db, taleId);
      const deletedIndices: number[] = [];
      for (const row of rows) {
        parseTurnEntries(row).forEach((entry, offset) => {
          if (ids.has(entry.id)) {
            deletedIndices.push(row.entry_start_index + offset);
          }
        });
      }

      const relocatedChapters: Array<{
        targetEntryId: string;
        fromId: string;
        text: string;
        folded?: boolean;
      }> = [];
      const staleChapterUpdates: Array<{
        endEntryId: string;
        fromIdOverride?: string;
      }> = [];

      if (preChapters.length > 0 && deletedIndices.length > 0) {
        const allChapterAnchors = new Set(
          preChapters.map((chapter) => chapter.endEntryId),
        );
        for (const chapter of preChapters) {
          const touched = deletedIndices.some(
            (index) => chapter.startIndex <= index && index <= chapter.endIndex,
          );
          if (!touched) continue;
          const spanEntries = await selectLogEntries(
            db,
            taleId,
            chapter.startIndex,
            chapter.endIndex - chapter.startIndex + 1,
          );
          const surviving = spanEntries.filter((entry) => !ids.has(entry.id));
          if (surviving.length === 0) continue;
          const nextFromId = ids.has(chapter.fromId)
            ? surviving[0].id
            : chapter.fromId;
          if (ids.has(chapter.endEntryId)) {
            const candidate = surviving.at(-1);
            if (candidate && !allChapterAnchors.has(candidate.id)) {
              relocatedChapters.push({
                targetEntryId: candidate.id,
                fromId: nextFromId,
                text: chapter.text,
                ...(chapter.folded ? { folded: true } : {}),
              });
            }
          } else {
            staleChapterUpdates.push({
              endEntryId: chapter.endEntryId,
              ...(nextFromId !== chapter.fromId
                ? { fromIdOverride: nextFromId }
                : {}),
            });
          }
        }
      }

      for (const row of [...rows].sort((a, b) => b.seq - a.seq)) {
        const kept = parseTurnEntries(row).filter(
          (entry) => !ids.has(entry.id),
        );
        const removed = row.entry_count - kept.length;
        if (kept.length === 0) {
          await db.execute(`DELETE FROM tale_turns WHERE id = ?`, [row.id]);
          await shiftTurnsAfter(db, taleId, row.seq, -1, -removed);
        } else {
          await db.execute(
            `UPDATE tale_turns
             SET entries_json = ?, entry_count = ?, updated_at = ?
             WHERE id = ?`,
            [
              JSON.stringify(sanitizeTurnEntries(kept)),
              kept.length,
              now,
              row.id,
            ],
          );
          await shiftTurnsAfter(db, taleId, row.seq, 0, -removed);
        }
      }

      for (const update of staleChapterUpdates) {
        await markChapterStaleByIdInTx(
          db,
          taleId,
          update.endEntryId,
          now,
          update.fromIdOverride,
        );
      }
      for (const relocated of relocatedChapters) {
        const [targetRow] = await selectTurnRowsForEntryIds(db, taleId, [
          relocated.targetEntryId,
        ]);
        if (!targetRow) continue;
        const nextEntries = parseTurnEntries(targetRow).map((entry) =>
          entry.id === relocated.targetEntryId
            ? {
                ...entry,
                memory: {
                  fromId: relocated.fromId,
                  text: relocated.text,
                  stale: true,
                  ...(relocated.folded ? { folded: true } : {}),
                },
              }
            : entry,
        );
        await db.execute(
          `UPDATE tale_turns SET entries_json = ?, updated_at = ? WHERE id = ?`,
          [JSON.stringify(sanitizeTurnEntries(nextEntries)), now, targetRow.id],
        );
      }

      await finishLogSplice(db, taleId, now, session);
    });
  });
}

export async function insertLogEntries(
  taleId: string,
  afterId: string | null,
  entries: LogEntry[],
  session?: TaleSessionState,
): Promise<void> {
  const inserted = sanitizeTurnEntries(entries);
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const now = Date.now();
    await withTransaction(db, async (db) => {
      await requireTaleRow(db, taleId);
      await markLinkedTaleForPush(db, taleId);
      const count = await selectLogCount(db, taleId);

      let row: TaleTurnRow | undefined;
      let at = 0;
      if (afterId === null) {
        [row] = await db.select<TaleTurnRow[]>(
          `SELECT * FROM tale_turns WHERE tale_id = ? ORDER BY seq ASC LIMIT 1`,
          [taleId],
        );
      } else {
        [row] = await selectTurnRowsForEntryIds(db, taleId, [afterId]);
        if (!row) throw new Error("Tale log entry not found");
        at = parseTurnEntries(row).findIndex((e) => e.id === afterId) + 1;
      }

      const insertedAtIndex = row ? row.entry_start_index + at : count;
      if (!row || (afterId !== null && row.entry_start_index + at === count)) {
        await insertTurn(
          db,
          taleId,
          { entries: inserted, createdAt: now },
          (row?.seq ?? 0) + 1,
          count,
          now,
        );
      } else {
        const next = parseTurnEntries(row);
        next.splice(at, 0, ...inserted);
        await db.execute(
          `UPDATE tale_turns
           SET entries_json = ?, entry_count = ?, updated_at = ?
           WHERE id = ?`,
          [JSON.stringify(sanitizeTurnEntries(next)), next.length, now, row.id],
        );
        await shiftTurnsAfter(db, taleId, row.seq, 0, inserted.length);
        await markEnclosingChapterStaleInTx(db, taleId, insertedAtIndex, now);
      }
      await finishLogSplice(db, taleId, now, session);
    });
  });
}

export interface IndexedLogEntry {
  index: number;
  entry: LogEntry;
}

async function selectIndexedEntries(
  db: Database,
  taleId: string,
  where: string,
  params: unknown[],
  limit: number,
): Promise<IndexedLogEntry[]> {
  const rows = await db.select<Array<{ idx: number; entry_json: string }>>(
    `SELECT tt.entry_start_index + CAST(entry.key AS INTEGER) AS idx,
            entry.value AS entry_json
     FROM tale_turns tt, json_each(tt.entries_json) entry
     WHERE tt.tale_id = ? AND ${where}
     ORDER BY idx DESC
     LIMIT ?`,
    [taleId, ...params, limit],
  );
  return rows.flatMap((row) => {
    const entry = parseJsonValue<LogEntry>(row.entry_json);
    return entry ? [{ index: Number(row.idx), entry }] : [];
  });
}

async function selectLegacyEntries(
  db: Database,
  taleId: string,
): Promise<IndexedLogEntry[]> {
  const entries = await selectLogEntries(
    db,
    taleId,
    0,
    await selectLogCount(db, taleId),
  );
  return entries.map((entry, index) => ({ index, entry }));
}

const ASCII_TEXT = /^\p{ASCII}*$/u;

async function searchEntryText(
  taleId: string,
  needles: string[],
  beforeIndex: number,
  limit: number,
): Promise<IndexedLogEntry[]> {
  const matches = ({ entry }: IndexedLogEntry) => {
    const text = entry.text.toLowerCase();
    return needles.every((needle) => text.includes(needle));
  };
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    if (!(await hasSplitStorage(db, taleId))) {
      return (await selectLegacyEntries(db, taleId))
        .filter((found) => found.index < beforeIndex && matches(found))
        .reverse()
        .slice(0, limit);
    }
    // SQLite's lower() folds only ASCII, so other needles are matched in JS.
    const asciiNeedles = needles.filter((needle) => ASCII_TEXT.test(needle));
    const exact = asciiNeedles.length === needles.length;
    const found = await selectIndexedEntries(
      db,
      taleId,
      [
        "tt.entry_start_index < ?",
        "tt.entry_start_index + CAST(entry.key AS INTEGER) < ?",
        ...asciiNeedles.map(
          () => "instr(lower(json_extract(entry.value, '$.text')), ?) > 0",
        ),
      ].join(" AND "),
      [beforeIndex, beforeIndex, ...asciiNeedles],
      exact ? limit : -1,
    );
    return exact ? found : found.filter(matches).slice(0, limit);
  });
}

export async function searchLogEntries(
  taleId: string,
  query: string,
  limit: number,
): Promise<IndexedLogEntry[]> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (words.length === 0) return [];
  return searchEntryText(taleId, words, Number.MAX_SAFE_INTEGER, limit);
}

export async function searchLogText(
  taleId: string,
  phrase: string,
  beforeIndex: number,
  limit: number,
): Promise<IndexedLogEntry[]> {
  const needle = phrase.trim().toLowerCase();
  if (!needle || beforeIndex <= 0 || limit <= 0) return [];
  return searchEntryText(taleId, [needle], beforeIndex, limit);
}

export async function findLogEntries(
  taleId: string,
  entryIds: string[],
): Promise<IndexedLogEntry[]> {
  const ids = [...new Set(entryIds)];
  if (!ids.length) return [];
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    if (!(await hasSplitStorage(db, taleId))) {
      const wanted = new Set(ids);
      return (await selectLegacyEntries(db, taleId)).filter(({ entry }) =>
        wanted.has(entry.id),
      );
    }
    return selectIndexedEntries(
      db,
      taleId,
      `json_extract(entry.value, '$.id') IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(ids)],
      ids.length,
    );
  });
}

export async function getLogCount(taleId: string): Promise<number> {
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    return selectLogCount(db, taleId);
  });
}

export async function exportTalePackage(
  taleId: string,
): Promise<TalePackageV1> {
  return enqueueLocalOperation(async () => {
    const db = await getDb();
    const row = await selectTaleRow(db, taleId);
    if (!row) throw new Error("Tale not found");

    const stateRow = await selectStateRow(db, taleId);
    const state = parseStateRow(stateRow, legacyStateFromRow(row));
    const splitStorage = await hasSplitStorage(db, taleId);
    const turnRows = await db.select<TaleTurnRow[]>(
      `SELECT * FROM tale_turns WHERE tale_id = ? ORDER BY seq ASC`,
      [taleId],
    );
    const turns = splitStorage
      ? turnRows.map((turn) => ({
          id: turn.id,
          seq: turn.seq,
          createdAt: turn.created_at,
          updatedAt: turn.updated_at,
          entries: sanitizeLogEntries(parseTurnEntries(turn)),
        }))
      : (parseJsonValue<LogEntry[]>(row.log) ?? []).map((entry, index) => ({
          id: uuidv4(),
          seq: index + 1,
          createdAt: row.created_at + index,
          updatedAt: row.updated_at,
          entries: sanitizeLogEntries([entry]),
        }));

    const thumbnail = toUint8Array(row.thumbnail_data ?? null);
    const thumbnailAssetId = thumbnail ? "thumbnail" : undefined;
    const gameMode =
      row.game_mode === GameMode.STORY_TELLER
        ? GameMode.STORY_TELLER
        : GameMode.GM;

    return {
      format: "hakawati-tale-package",
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      tale: {
        id: row.id,
        title: row.name,
        description: row.description,
        gameMode,
        ...(thumbnailAssetId ? { thumbnailAssetId } : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        schemaVersion: row.schema_version ?? TALE_SCHEMA_VERSION,
        ...(sourceFromRow(row) ? { source: sourceFromRow(row) } : {}),
      },
      state: {
        stateSchemaVersion:
          stateRow?.state_schema_version ?? TALE_STATE_SCHEMA_VERSION,
        data: state,
      },
      turns,
      assets: thumbnail
        ? [
            {
              id: thumbnailAssetId ?? "thumbnail",
              role: "thumbnail",
              contentType:
                detectCoverImageContentType(thumbnail) ??
                "application/octet-stream",
              dataBase64: bytesToBase64(thumbnail),
            },
          ]
        : [],
    };
  });
}

export async function importTalePackage(
  input: TalePackageV1,
  options: { preserveId?: boolean; title?: string } = {},
): Promise<string> {
  const { payload, thumbnail, state, turns } = prepareTalePackageWrite(input);
  const source = sourceColumns(packageSource(payload));

  const requestedId = options.preserveId ? payload.tale.id : uuidv4();
  let taleId = requestedId;
  const now = Date.now();
  await enqueueLocalOperation(async () => {
    const db = await getDb();
    const existing = await selectTaleRow(db, requestedId);
    taleId = existing ? uuidv4() : requestedId;

    await withTransaction(db, async (db) => {
      await db.execute(
        `INSERT INTO tales (
        id,
        name,
        description,
        thumbnail_data,
        author_note,
        components,
        story_cards,
        scenario_id,
        source_type,
        source_scenario_id,
        source_scenario_version_id,
        source_scenario_title,
        stats,
        inventory,
        log,
        game_mode,
        undo_stack,
        save_version,
        schema_version,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 1, ?, ?, ?)`,
        [
          taleId,
          options.title ?? payload.tale.title,
          payload.tale.description,
          thumbnail,
          getAuthorNote(state.components),
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          source.sourceType,
          source.sourceScenarioId,
          source.sourceScenarioVersionId,
          source.sourceScenarioTitle,
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          payload.tale.gameMode,
          payload.tale.schemaVersion,
          now,
          now,
        ],
      );
      await replaceState(db, taleId, state, now);
      await insertTurns(db, taleId, turns, 1, 0, now);
      await refreshTaleLogSummary(db, taleId);
      await replaceSession(db, taleId, createTaleSessionState(), now);
    });
  });

  return taleId;
}

export async function replaceTaleWithPackage(
  taleId: string,
  input: TalePackageV1,
  options: {
    title?: string;
    expectedSaveVersion?: number;
    canReplace?: () => boolean;
  } = {},
): Promise<boolean> {
  const { payload, thumbnail, state, turns } = prepareTalePackageWrite(input);
  const source = sourceColumns(packageSource(payload));
  const now = Date.now();

  return enqueueLocalOperation(async () => {
    const db = await getDb();
    return withTransaction(db, async (db) => {
      const current = await requireTaleRow(db, taleId);
      if (
        (options.expectedSaveVersion !== undefined &&
          Number(current.save_version ?? 1) !== options.expectedSaveVersion) ||
        options.canReplace?.() === false
      ) {
        return false;
      }
      await markLinkedTaleForPush(db, taleId);
      // Cloud packages carry no cover bytes, so a pulled tale keeps its own.
      await db.execute(
        `UPDATE tales SET
           name = ?,
           description = ?,
           thumbnail_data = COALESCE(?, thumbnail_data),
           author_note = ?,
           components = ?,
           story_cards = ?,
           source_type = ?,
           source_scenario_id = ?,
           source_scenario_version_id = ?,
           source_scenario_title = ?,
           stats = ?,
           inventory = ?,
           log = ?,
           game_mode = ?,
           undo_stack = ?,
           save_version = save_version + 1,
           schema_version = ?,
           updated_at = ?
         WHERE id = ?`,
        [
          options.title ?? payload.tale.title,
          payload.tale.description,
          thumbnail,
          getAuthorNote(state.components),
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          source.sourceType,
          source.sourceScenarioId,
          source.sourceScenarioVersionId,
          source.sourceScenarioTitle,
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          LEGACY_JSON_PLACEHOLDER,
          payload.tale.gameMode,
          LEGACY_JSON_PLACEHOLDER,
          payload.tale.schemaVersion,
          now,
          taleId,
        ],
      );
      await db.execute(`DELETE FROM tale_sessions WHERE tale_id = ?`, [taleId]);
      await db.execute(`DELETE FROM tale_turns WHERE tale_id = ?`, [taleId]);
      await db.execute(`DELETE FROM tale_states WHERE tale_id = ?`, [taleId]);
      await replaceState(db, taleId, state, now);
      await insertTurns(db, taleId, turns, 1, 0, now);
      await refreshTaleLogSummary(db, taleId);
      await replaceSession(db, taleId, createTaleSessionState(), now);
      return true;
    });
  });
}
