import { Blob as NodeBlob } from "node:buffer";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTaleCurrentState,
  createTaleSessionState,
} from "@/lib/tale-storage";
import { GameMode } from "@/types/context.type";
import { LogEntryMode, LogEntryRole, type LogEntry } from "@/types/log.type";
import type { TaleMutableSnapshot } from "@/services/tale.service";
import type { SyncCapabilities } from "@/services/sync";
import type { SyncProfile } from "@/types/sync.type";

type SqlParam = string | number | bigint | Uint8Array | null;

type TestDatabase = {
  path: string;
  execute: (
    sql: string,
    params?: SqlParam[],
  ) => Promise<{ rowsAffected: number }>;
  select: <T>(sql: string, params?: SqlParam[]) => Promise<T>;
  close: () => void;
  raw: DatabaseSync;
};

const dbState = vi.hoisted(() => ({
  current: null as TestDatabase | null,
}));

const coverUploadHttp = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => coverUploadHttp);

vi.mock("@/services/db", () => ({
  getDb: vi.fn(async () => {
    if (!dbState.current) {
      throw new Error("Test database was not initialized");
    }
    return dbState.current;
  }),
}));

// Exercise the real transaction wrapper over one SQLite connection, mirroring
// the native bridge. Rust tests separately verify SQLx pinning and rollback.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (
    command: string,
    args: {
      sql?: string;
      values?: SqlParam[];
      select?: boolean;
      commit?: boolean;
    },
  ) => {
    const db = dbState.current;
    if (!db) throw new Error("Test database was not initialized");
    if (command === "begin_database_transaction") {
      await db.execute("BEGIN");
      return 1;
    }
    if (command === "query_database_transaction") {
      return args.select
        ? db.select(args.sql!, args.values)
        : db.execute(args.sql!, args.values);
    }
    if (command === "end_database_transaction") {
      await db.execute(args.commit ? "COMMIT" : "ROLLBACK");
      return;
    }
    throw new Error(`Unexpected native command: ${command}`);
  },
}));

function createAdapter(): TestDatabase {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");

  return {
    path: "sqlite:test",
    raw,
    async execute(sql: string, params: SqlParam[] = []) {
      return { rowsAffected: Number(raw.prepare(sql).run(...params).changes) };
    },
    async select<T>(sql: string, params: SqlParam[] = []) {
      // Native IPC returns SQLite blobs as JSON byte arrays.
      return raw
        .prepare(sql)
        .all(...params)
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              ArrayBuffer.isView(value)
                ? Array.from(value as Uint8Array)
                : value,
            ]),
          ),
        ) as T;
    },
    close() {
      raw.close();
    },
  };
}

const migrationFiles = [
  "001_create_scenarios.sql",
  "002_create_tales.sql",
  "003_add_prompt_components.sql",
  "004_split_tale_storage.sql",
  "005_add_sync_metadata.sql",
  "006_add_scenario_content_catalog_metadata.sql",
  "007_unify_scenario_draft_cover.sql",
  "008_create_assistant_chats.sql",
  "009_add_sync_pending_writes.sql",
];

function applyMigration(db: TestDatabase, index: number) {
  db.raw.exec(
    readFileSync(
      join(process.cwd(), "src-tauri", "migrations", migrationFiles[index]),
      "utf8",
    ),
  );
}

function applyMigrations(db: TestDatabase, count = migrationFiles.length) {
  for (let index = 0; index < count; index += 1) {
    applyMigration(db, index);
  }
}

function gmEntry(id: string, text = id): LogEntry {
  return {
    id,
    role: LogEntryRole.GM,
    mode: LogEntryMode.STORY,
    text,
  };
}

function playerEntry(id: string, text = id): LogEntry {
  return {
    id,
    role: LogEntryRole.PLAYER,
    mode: LogEntryMode.DO,
    text,
  };
}

function emptyState() {
  return createTaleCurrentState({
    components: [],
    storyCards: [],
    stats: [],
    inventory: [],
  });
}

async function createEmptyTale(thumbnail?: Uint8Array) {
  const { createTale } = await import("./tale.repository");
  return createTale({
    name: "Iron Valley",
    description: "A local tale.",
    thumbnail,
    components: [],
    storyCards: [],
    stats: [],
    inventory: [],
    log: [],
    gameMode: GameMode.STORY_TELLER,
    undoStack: [],
  });
}

describe("tale repository SQLite storage", () => {
  beforeEach(() => {
    dbState.current = createAdapter();
  });

  afterEach(() => {
    dbState.current?.close();
    dbState.current = null;
  });

  it("preserves exact action snapshots and stat descriptions through export/import", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, exportTalePackage, importTalePackage, getTale } =
      await import("./tale.repository");
    const taleId = await createEmptyTale();
    const before = {
      stats: [
        {
          name: "HP",
          description: "Your remaining health",
          value: 95,
          range: [0, 100] as [number, number],
        },
      ],
      inventory: [{ id: "key", name: "Key", description: "Opens the vault" }],
    };
    const after = {
      stats: [{ ...before.stats[0], value: 100 }],
      inventory: [],
    };
    await appendTurn(
      taleId,
      {
        entries: [{ ...gmEntry("gm"), actionState: { before, after } }],
        createdAt: 1,
      },
      { ...emptyState(), gm: { ...after, scratchpad: {} } },
      createTaleSessionState(),
    );
    const importedId = await importTalePackage(await exportTalePackage(taleId));
    const imported = await getTale(importedId);
    expect(imported?.log[0].actionState).toEqual({ before, after });
    expect(imported?.stats[0].description).toBe("Your remaining health");
  });

  it("rolls back destructive turn replacement when a later turn is invalid", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, getLogEntries, getTaleSaveVersion, replaceTurns } =
      await import("./tale.repository");
    const taleId = await createEmptyTale();
    await appendTurn(
      taleId,
      { entries: [gmEntry("original", "Keep this story")], createdAt: 1 },
      emptyState(),
      createTaleSessionState(),
    );
    const version = await getTaleSaveVersion(taleId);
    await expect(
      replaceTurns(taleId, [
        { id: "replacement", seq: 1, entries: [gmEntry("new")], createdAt: 2 },
        { id: "invalid", seq: 2, entries: [], createdAt: 3 },
      ]),
    ).rejects.toThrow("at least one log entry");
    expect(await getLogEntries(taleId, 0, 10)).toEqual([
      gmEntry("original", "Keep this story"),
    ]);
    expect(await getTaleSaveVersion(taleId)).toBe(version);
  });

  it("rolls back appended history if writing current state fails", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, getLogEntries, getLogCount, getTaleSaveVersion } =
      await import("./tale.repository");
    const taleId = await createEmptyTale();
    const version = await getTaleSaveVersion(taleId);
    dbState.current!.raw.exec(
      "CREATE TRIGGER fail_state BEFORE UPDATE ON tale_states BEGIN SELECT RAISE(ABORT, 'Injected state write failure'); END",
    );
    await expect(
      appendTurn(
        taleId,
        { entries: [gmEntry("unsaved")], createdAt: 1 },
        emptyState(),
        createTaleSessionState(),
      ),
    ).rejects.toThrow("Injected state write failure");
    expect(await getLogEntries(taleId, 0, 10)).toEqual([]);
    expect(await getLogCount(taleId)).toBe(0);
    expect(await getTaleSaveVersion(taleId)).toBe(version);
  });

  it("reports a failed log read instead of an empty log", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, getLogEntries, getLogCount } = await import(
      "./tale.repository"
    );
    const taleId = await createEmptyTale();
    await appendTurn(
      taleId,
      { entries: [gmEntry("saved")], createdAt: 1 },
      emptyState(),
      createTaleSessionState(),
    );
    dbState.current!.raw.exec("DROP TABLE tale_states");
    await expect(getLogEntries(taleId, 0, 10)).rejects.toThrow("tale_states");
    await expect(getLogCount(taleId)).rejects.toThrow("tale_states");
  });

  it("migrates legacy tale blobs into state, session, and indexed one-entry turns", () => {
    const db = dbState.current!;
    applyMigrations(db, 3);

    const log = [playerEntry("legacy-player"), gmEntry("legacy-gm")];
    db.raw
      .prepare(
        `INSERT INTO tales (
          id,
          name,
          description,
          thumbnail_data,
          author_note,
          story_cards,
          scenario_id,
          stats,
          inventory,
          undo_stack,
          log,
          game_mode,
          version,
          created_at,
          updated_at,
          components
        )
        VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        "legacy-tale",
        "Legacy",
        "Legacy description",
        "Remember the gate.",
        JSON.stringify([
          { id: "card", title: "Gate", triggers: [], content: "" },
        ]),
        JSON.stringify([{ name: "HP", value: 10, range: [0, 20] }]),
        JSON.stringify([{ id: "item", name: "Lantern" }]),
        JSON.stringify([gmEntry("undo")]),
        JSON.stringify(log),
        GameMode.STORY_TELLER,
        100,
        200,
        JSON.stringify([]),
      );

    applyMigration(db, 3);

    const stateRows = db.raw
      .prepare("SELECT * FROM tale_states WHERE tale_id = ?")
      .all("legacy-tale");
    const sessionRows = db.raw
      .prepare("SELECT * FROM tale_sessions WHERE tale_id = ?")
      .all("legacy-tale");
    const turns = db.raw
      .prepare(
        `SELECT seq, entries_json, entry_start_index, entry_count
         FROM tale_turns
         WHERE tale_id = ?
         ORDER BY seq ASC`,
      )
      .all("legacy-tale") as Array<{
      seq: number;
      entries_json: string;
      entry_start_index: number;
      entry_count: number;
    }>;
    const summary = db.raw
      .prepare(
        `SELECT log_count, last_log_entry_json
         FROM tales
         WHERE id = ?`,
      )
      .get("legacy-tale") as {
      log_count: number;
      last_log_entry_json: string;
    };

    expect(stateRows).toHaveLength(1);
    expect(sessionRows).toHaveLength(1);
    expect(turns.map((turn) => turn.seq)).toEqual([1, 2]);
    expect(turns.map((turn) => turn.entry_start_index)).toEqual([0, 1]);
    expect(turns.map((turn) => turn.entry_count)).toEqual([1, 1]);
    expect(JSON.parse(turns[0].entries_json)[0].id).toBe("legacy-player");
    expect(JSON.parse(turns[1].entries_json)[0].id).toBe("legacy-gm");
    expect(summary.log_count).toBe(2);
    expect(JSON.parse(summary.last_log_entry_json).id).toBe("legacy-gm");
  });

  it("falls back when legacy JSON fields are valid but not expected arrays", () => {
    const db = dbState.current!;
    applyMigrations(db, 3);

    db.raw
      .prepare(
        `INSERT INTO tales (
          id,
          name,
          description,
          thumbnail_data,
          author_note,
          story_cards,
          scenario_id,
          stats,
          inventory,
          undo_stack,
          log,
          game_mode,
          version,
          created_at,
          updated_at,
          components
        )
        VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        "wrong-shape-tale",
        "Wrong Shape",
        "Legacy description",
        "Remember the gate.",
        "{}",
        "{}",
        "{}",
        "{}",
        "{}",
        GameMode.STORY_TELLER,
        100,
        200,
        "{}",
      );

    applyMigration(db, 3);

    const stateRow = db.raw
      .prepare("SELECT state_json FROM tale_states WHERE tale_id = ?")
      .get("wrong-shape-tale") as { state_json: string };
    const sessionRow = db.raw
      .prepare("SELECT undo_stack_json FROM tale_sessions WHERE tale_id = ?")
      .get("wrong-shape-tale") as { undo_stack_json: string };
    const turnCount = db.raw
      .prepare("SELECT COUNT(*) AS count FROM tale_turns WHERE tale_id = ?")
      .get("wrong-shape-tale") as { count: number };
    const summary = db.raw
      .prepare(
        `SELECT log_count, last_log_entry_json
         FROM tales
         WHERE id = ?`,
      )
      .get("wrong-shape-tale") as {
      log_count: number;
      last_log_entry_json: string | null;
    };
    const state = JSON.parse(stateRow.state_json);

    expect(state.components).toEqual([]);
    expect(state.storyCards).toEqual([]);
    expect(state.gm.stats).toEqual([]);
    expect(state.gm.inventory).toEqual([]);
    expect(JSON.parse(sessionRow.undo_stack_json)).toEqual([]);
    expect(turnCount.count).toBe(0);
    expect(summary.log_count).toBe(0);
    expect(summary.last_log_entry_json).toBeNull();
  });

  it("appends, reads, replaces, edits, and trims true multi-entry turns", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const {
      appendTurn,
      getLogCount,
      getLogEntries,
      replaceTurnContainingEntries,
      trimLogToEntryCount,
      updateLogEntry,
    } = await import("./tale.repository");
    const taleId = await createEmptyTale();
    const state = emptyState();
    const session = createTaleSessionState();
    const player = playerEntry("player-1", "Open the door.");
    const gm = gmEntry("gm-1", "The hinges scream.");

    await appendTurn(
      taleId,
      { entries: [player, gm], createdAt: 300 },
      state,
      session,
    );

    const rows = db.raw
      .prepare("SELECT * FROM tale_turns WHERE tale_id = ?")
      .all(taleId) as Array<{ entries_json: string; entry_count: number }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].entry_count).toBe(2);
    expect(
      JSON.parse(rows[0].entries_json).map((entry: LogEntry) => entry.id),
    ).toEqual(["player-1", "gm-1"]);
    expect(await getLogCount(taleId)).toBe(2);
    expect(
      (await getLogEntries(taleId, 0, 2)).map((entry) => entry.id),
    ).toEqual(["player-1", "gm-1"]);

    const newGm = gmEntry("gm-2", "The door opens.");
    await replaceTurnContainingEntries(
      taleId,
      [player.id, gm.id],
      { entries: [player, newGm], createdAt: 400 },
      state,
      session,
    );
    expect(
      (await getLogEntries(taleId, 0, 2)).map((entry) => entry.id),
    ).toEqual(["player-1", "gm-2"]);

    await appendTurn(
      taleId,
      {
        entries: [playerEntry("player-2"), gmEntry("gm-3")],
        createdAt: 500,
      },
      state,
      session,
    );
    await updateLogEntry(
      taleId,
      "gm-2",
      { text: "The iron door opens." },
      state,
      session,
    );
    expect((await getLogEntries(taleId, 1, 1))[0].text).toBe(
      "The iron door opens.",
    );

    await trimLogToEntryCount(taleId, 3, state, session);
    expect(await getLogCount(taleId)).toBe(3);
    expect(
      (await getLogEntries(taleId, 0, 10)).map((entry) => entry.id),
    ).toEqual(["player-1", "gm-2", "player-2"]);
    const trimmedRows = db.raw
      .prepare("SELECT * FROM tale_turns WHERE tale_id = ? ORDER BY seq ASC")
      .all(taleId) as Array<{ entry_count: number }>;
    expect(trimmedRows.map((row) => row.entry_count)).toEqual([2, 1]);
  });

  it("rejects child-table writes for missing tales before creating orphan rows", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const {
      appendTurn,
      getLogCount,
      replaceCurrentState,
      replaceTurns,
      trimLogToEntryCount,
    } = await import("./tale.repository");
    const state = emptyState();
    const session = createTaleSessionState();

    await expect(
      appendTurn(
        "missing-tale",
        { entries: [gmEntry("gm-1")], createdAt: 1 },
        state,
        session,
      ),
    ).rejects.toThrow("Tale not found");
    await expect(
      replaceCurrentState("missing-tale", state, session),
    ).rejects.toThrow("Tale not found");
    await expect(
      replaceTurns("missing-tale", [
        { id: "turn-1", seq: 1, entries: [gmEntry("gm-2")], createdAt: 2 },
      ]),
    ).rejects.toThrow("Tale not found");
    await expect(
      trimLogToEntryCount("missing-tale", 0, state, session),
    ).rejects.toThrow("Tale not found");

    expect(await getLogCount("missing-tale")).toBe(0);
    expect(
      db.raw
        .prepare("SELECT COUNT(*) AS count FROM tale_turns WHERE tale_id = ?")
        .get("missing-tale"),
    ).toMatchObject({ count: 0 });
    expect(
      db.raw
        .prepare("SELECT COUNT(*) AS count FROM tale_states WHERE tale_id = ?")
        .get("missing-tale"),
    ).toMatchObject({ count: 0 });
    expect(
      db.raw
        .prepare(
          "SELECT COUNT(*) AS count FROM tale_sessions WHERE tale_id = ?",
        )
        .get("missing-tale"),
    ).toMatchObject({ count: 0 });
  });

  it("stores new split tales in split tables while legacy blobs stay placeholders", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const { createTale, getTale } = await import("./tale.repository");

    const taleId = await createTale({
      name: "Split Canon",
      description: "Canonical split storage.",
      components: [],
      storyCards: [],
      stats: [{ name: "HP", value: 12, range: [0, 20] }],
      inventory: [{ id: "item-1", name: "Lantern" }],
      log: [playerEntry("player-1"), gmEntry("gm-1")],
      gameMode: GameMode.STORY_TELLER,
      undoStack: [gmEntry("undo-1")],
    });

    const legacyRow = db.raw
      .prepare(
        `SELECT components, story_cards, stats, inventory, log, undo_stack
         FROM tales
         WHERE id = ?`,
      )
      .get(taleId) as Record<string, string>;
    const tale = await getTale(taleId);

    expect(JSON.parse(legacyRow.components)).toEqual([]);
    expect(JSON.parse(legacyRow.story_cards)).toEqual([]);
    expect(JSON.parse(legacyRow.stats)).toEqual([]);
    expect(JSON.parse(legacyRow.inventory)).toEqual([]);
    expect(JSON.parse(legacyRow.log)).toEqual([]);
    expect(JSON.parse(legacyRow.undo_stack)).toEqual([]);
    expect(tale?.log.map((entry) => entry.id)).toEqual(["player-1", "gm-1"]);
    expect(tale?.stats[0].value).toBe(12);
    expect(tale?.inventory[0].name).toBe("Lantern");
    expect(tale?.undoStack[0].id).toBe("undo-1");
  });

  it("migrates legacy scenarios to content and backfills local tale source", () => {
    const db = dbState.current!;
    applyMigrations(db, 5);

    db.raw
      .prepare(
        `INSERT INTO scenarios (
          id,
          name,
          thumbnail_data,
          initial_game_mode,
          initial_description,
          initial_author_note,
          initial_stats,
          initial_inventory,
          initial_story_cards,
          opening_text,
          created_at,
          updated_at,
          components
        )
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "scenario-1",
        "Iron Gate",
        GameMode.STORY_TELLER,
        "A gate waits.",
        "Keep it tense.",
        JSON.stringify([{ name: "Nerve", value: 5, range: [0, 10] }]),
        JSON.stringify(["Iron key"]),
        JSON.stringify([
          {
            id: "gatekeeper",
            title: "Gatekeeper",
            triggers: ["gatekeeper"],
            content: "The gatekeeper remembers.",
            category: "Character",
            isPinned: false,
          },
        ]),
        "Rain needles the gate.",
        100,
        200,
        JSON.stringify([
          {
            id: "plot",
            type: "plot",
            content: "A gate waits.",
            createdAt: 100,
            updatedAt: 200,
          },
        ]),
      );
    db.raw
      .prepare(
        `INSERT INTO tales (
          id,
          name,
          description,
          thumbnail_data,
          author_note,
          story_cards,
          scenario_id,
          stats,
          inventory,
          undo_stack,
          log,
          game_mode,
          created_at,
          updated_at,
          components
        )
        VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "tale-1",
        "Iron Gate Tale",
        "A local tale.",
        "",
        "[]",
        "scenario-1",
        "[]",
        "[]",
        "[]",
        "[]",
        GameMode.STORY_TELLER,
        300,
        400,
        "[]",
      );

    applyMigration(db, 5);

    const scenarioRow = db.raw
      .prepare("SELECT content FROM scenarios WHERE id = ?")
      .get("scenario-1") as { content: string };
    const content = JSON.parse(scenarioRow.content) as Array<{
      type: string;
      id: string;
      name?: string;
      title?: string;
    }>;
    const taleRow = db.raw
      .prepare(
        `SELECT source_type, source_scenario_id
         FROM tales
         WHERE id = ?`,
      )
      .get("tale-1") as {
      source_type: string;
      source_scenario_id: string;
    };

    expect(content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "prompt_component", id: "plot" }),
        expect.objectContaining({ type: "story_card", id: "gatekeeper" }),
        expect.objectContaining({
          type: "stat",
          id: "stat-nerve-1",
          name: "Nerve",
        }),
        expect.objectContaining({
          type: "inventory_item",
          id: "inventory_item-iron-key-1",
          name: "Iron key",
        }),
      ]),
    );
    expect(taleRow).toEqual({
      source_type: "local",
      source_scenario_id: "scenario-1",
    });
  });

  it("preserves tale source metadata through packages", async () => {
    applyMigrations(dbState.current!);
    const { createTale, exportTalePackage, getTale, importTalePackage } =
      await import("./tale.repository");

    const taleId = await createTale({
      name: "Catalog Tale",
      description: "Started from catalog.",
      thumbnail: null,
      components: [],
      storyCards: [],
      source: {
        type: "catalog",
        scenarioId: "catalog-1",
        scenarioVersionId: "version-1",
        scenarioTitle: "Iron Gate",
      },
      stats: [],
      inventory: [],
      log: [gmEntry("opening", "Rain needles the gate.")],
      gameMode: GameMode.STORY_TELLER,
      undoStack: [],
    });

    const exported = await exportTalePackage(taleId);
    const importedId = await importTalePackage(exported);
    const fallbackImportedId = await importTalePackage({
      ...exported,
      tale: {
        ...exported.tale,
        source: undefined,
      },
      state: {
        ...exported.state,
        data: {
          ...exported.state.data,
          source: exported.tale.source,
        },
      },
    });

    expect((await getTale(taleId))?.source).toEqual(exported.tale.source);
    expect((await getTale(importedId))?.source).toEqual(exported.tale.source);
    expect((await getTale(fallbackImportedId))?.source).toEqual(
      exported.tale.source,
    );
  });

  it("scopes hosted sync state and preferences by account", async () => {
    applyMigrations(dbState.current!);
    const taleId = await createEmptyTale();
    const {
      getTaleSyncState,
      listTaleSyncPreferences,
      listTaleSyncStates,
      setTaleSyncPreference,
      upsertSyncProfile,
      upsertTaleSyncState,
    } = await import("./sync.repository");

    await upsertSyncProfile({
      id: "hosted",
      baseUrl: "https://sync.example",
      mode: "hosted",
      deviceId: "device-1",
    });
    await upsertTaleSyncState({
      profileId: "hosted",
      accountId: "account-a",
      localTaleId: taleId,
      remoteTaleId: "remote-a",
      contentRev: "1",
      metadataRev: "1",
      lastSyncedAt: 1,
      pendingStatus: "idle",
      lastErrorCode: null,
    });
    await upsertTaleSyncState({
      profileId: "hosted",
      accountId: "account-b",
      localTaleId: taleId,
      remoteTaleId: "remote-b",
      contentRev: "2",
      metadataRev: "2",
      lastSyncedAt: 2,
      pendingStatus: "push",
      lastErrorCode: null,
    });
    await setTaleSyncPreference({
      profileId: "hosted",
      accountId: "account-a",
      localTaleId: taleId,
      policy: "private",
    });
    await setTaleSyncPreference({
      profileId: "hosted",
      accountId: "account-b",
      localTaleId: taleId,
      policy: "sync",
    });

    expect(
      (await listTaleSyncStates("hosted", "account-a")).map(
        (state) => state.remoteTaleId,
      ),
    ).toEqual(["remote-a"]);
    expect(
      (await listTaleSyncStates("hosted", "account-b")).map(
        (state) => state.remoteTaleId,
      ),
    ).toEqual(["remote-b"]);
    expect(
      await getTaleSyncState({
        profileId: "hosted",
        accountId: "account-c",
        localTaleId: taleId,
      }),
    ).toBeNull();
    expect(
      (await listTaleSyncPreferences("hosted", "account-a")).map(
        (preference) => preference.policy,
      ),
    ).toEqual(["private"]);
    expect(
      (await listTaleSyncPreferences("hosted", "account-b")).map(
        (preference) => preference.policy,
      ),
    ).toEqual(["sync"]);
  });

  it("retains an unchanged sync preference generation and advances policy transitions", async () => {
    applyMigrations(dbState.current!);
    const taleId = await createEmptyTale();
    const { getTaleSyncPreference, setTaleSyncPreference, upsertSyncProfile } =
      await import("./sync.repository");
    const scope = {
      profileId: "hosted",
      accountId: "account-a",
      localTaleId: taleId,
    };
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);

    try {
      await upsertSyncProfile({
        id: "hosted",
        baseUrl: "https://sync.example",
        mode: "hosted",
        deviceId: "device-1",
      });
      await setTaleSyncPreference({ ...scope, policy: "sync" });
      await setTaleSyncPreference({ ...scope, policy: "sync" });
      expect((await getTaleSyncPreference(scope))?.updatedAt).toBe(1_000);

      await setTaleSyncPreference({ ...scope, policy: "private" });
      expect((await getTaleSyncPreference(scope))?.updatedAt).toBe(1_001);

      await setTaleSyncPreference({ ...scope, policy: "sync" });
      expect((await getTaleSyncPreference(scope))?.updatedAt).toBe(1_002);
    } finally {
      now.mockRestore();
    }
  });

  it("marks every non-conflicted link for push before a local turn write", async () => {
    applyMigrations(dbState.current!);
    const taleId = await createEmptyTale();
    const { appendTurn } = await import("./tale.repository");
    const { listTaleSyncStates, upsertSyncProfile, upsertTaleSyncState } =
      await import("./sync.repository");

    await upsertSyncProfile({
      id: "hosted",
      baseUrl: "https://sync.example",
      mode: "hosted",
      deviceId: "device-1",
    });

    await upsertTaleSyncState({
      profileId: "hosted",
      accountId: "account-a",
      localTaleId: taleId,
      remoteTaleId: "remote-a",
      contentRev: "1",
      metadataRev: "1",
      lastSyncedAt: 1,
      pendingStatus: "idle",
      lastErrorCode: "old_error",
    });
    await upsertTaleSyncState({
      profileId: "hosted",
      accountId: "account-b",
      localTaleId: taleId,
      remoteTaleId: "remote-b",
      contentRev: "2",
      metadataRev: "2",
      lastSyncedAt: 2,
      pendingStatus: "conflict",
      lastErrorCode: "content_conflict",
    });

    await appendTurn(
      taleId,
      { entries: [playerEntry("player-1")], createdAt: 300 },
      emptyState(),
      createTaleSessionState(),
    );

    expect(await listTaleSyncStates("hosted", "account-a")).toMatchObject([
      { pendingStatus: "push", lastErrorCode: null },
    ]);
    expect(await listTaleSyncStates("hosted", "account-b")).toMatchObject([
      { pendingStatus: "conflict", lastErrorCode: "content_conflict" },
    ]);
  });

  it("does not mark a locally edited tale as fully synced", async () => {
    applyMigrations(dbState.current!);
    const taleId = await createEmptyTale();
    const { appendTurn, getTaleSaveVersion } = await import(
      "./tale.repository"
    );
    const {
      getTaleSyncState,
      upsertSyncProfile,
      upsertTaleSyncStateIfTaleVersion,
    } = await import("./sync.repository");

    await upsertSyncProfile({
      id: "hosted",
      baseUrl: "https://sync.example",
      mode: "hosted",
      deviceId: "device-1",
    });
    const uploadedVersion = await getTaleSaveVersion(taleId);
    const state = {
      profileId: "hosted",
      accountId: "account-a",
      localTaleId: taleId,
      remoteTaleId: "remote-a",
      contentRev: "1",
      metadataRev: "1",
      lastSyncedAt: 1,
      pendingStatus: "idle" as const,
      lastErrorCode: null,
    };

    await expect(
      upsertTaleSyncStateIfTaleVersion(state, uploadedVersion),
    ).resolves.toBe(true);
    await appendTurn(
      taleId,
      { entries: [playerEntry("player-1")], createdAt: 300 },
      emptyState(),
      createTaleSessionState(),
    );

    await expect(
      upsertTaleSyncStateIfTaleVersion(
        { ...state, contentRev: "2", lastSyncedAt: 2 },
        uploadedVersion,
      ),
    ).resolves.toBe(false);
    await expect(
      getTaleSyncState({
        profileId: "hosted",
        accountId: "account-a",
        localTaleId: taleId,
      }),
    ).resolves.toMatchObject({
      contentRev: "1",
      pendingStatus: "push",
    });
  });

  it("keeps edits pending after upload and rejects obsolete acknowledgements", async () => {
    applyMigrations(dbState.current!);
    const taleId = await createEmptyTale();
    const { appendTurn, getTaleSaveVersion } = await import(
      "./tale.repository"
    );
    const {
      acknowledgeTaleSyncWrite,
      deleteTaleSyncState,
      getTaleSyncState,
      upsertSyncProfile,
      upsertTaleSyncState,
    } = await import("./sync.repository");
    await upsertSyncProfile({
      id: "hosted",
      baseUrl: "https://sync.example",
      mode: "hosted",
    });
    const original = {
      profileId: "hosted",
      accountId: "account-a",
      localTaleId: taleId,
      remoteTaleId: "remote-a",
      contentRev: "1",
      metadataRev: "2",
      lastSyncedAt: 1,
      pendingStatus: "push" as const,
      lastErrorCode: null,
    };
    await upsertTaleSyncState(original);
    const other = {
      ...original,
      accountId: "account-b",
      remoteTaleId: "remote-b",
    };
    await upsertTaleSyncState(other);
    const expectedSaveVersion = await getTaleSaveVersion(taleId);
    await appendTurn(
      taleId,
      { entries: [playerEntry("new-local-turn")], createdAt: 400 },
      emptyState(),
      createTaleSessionState(),
    );
    const acknowledgement = {
      expectedState: original,
      expectedSaveVersion,
      contentRev: "2",
      metadataRev: "3",
    };
    await expect(acknowledgeTaleSyncWrite(acknowledgement)).resolves.toBe(true);
    await expect(getTaleSyncState(original)).resolves.toMatchObject({
      contentRev: "2",
      metadataRev: "3",
      pendingStatus: "push",
    });
    await expect(getTaleSyncState(other)).resolves.toMatchObject({
      contentRev: "1",
      metadataRev: "2",
      remoteTaleId: "remote-b",
    });
    const pending = (await getTaleSyncState(original))!;
    await expect(
      acknowledgeTaleSyncWrite({
        expectedState: pending,
        expectedSaveVersion: await getTaleSaveVersion(taleId),
        contentRev: "3",
        metadataRev: "4",
      }),
    ).resolves.toBe(true);
    await expect(getTaleSyncState(original)).resolves.toMatchObject({
      contentRev: "3",
      metadataRev: "4",
      pendingStatus: "idle",
    });
    // An older response cannot move acknowledged revisions backwards.
    await expect(acknowledgeTaleSyncWrite(acknowledgement)).resolves.toBe(
      false,
    );
    const latest = (await getTaleSyncState(original))!;
    await upsertTaleSyncState({ ...latest, remoteTaleId: "replacement-link" });
    await expect(
      acknowledgeTaleSyncWrite({ ...acknowledgement, expectedState: latest }),
    ).resolves.toBe(false);
    await deleteTaleSyncState(original);
    await expect(acknowledgeTaleSyncWrite(acknowledgement)).resolves.toBe(
      false,
    );
    expect(await getTaleSyncState(original)).toBeNull();
  });

  it("adopts a landed write's revisions only from the link that sent it", async () => {
    applyMigrations(dbState.current!);
    const taleId = await createEmptyTale();
    const {
      adoptTaleSyncRevisions,
      getTaleSyncState,
      setTaleSyncStatus,
      upsertSyncProfile,
      upsertTaleSyncState,
    } = await import("./sync.repository");
    await upsertSyncProfile({
      id: "hosted",
      baseUrl: "https://sync.example",
      mode: "hosted",
    });
    const lostWrite = {
      profileId: "hosted",
      accountId: "account-a",
      localTaleId: taleId,
      remoteTaleId: "remote-a",
      contentRev: "2",
      metadataRev: "3",
      lastSyncedAt: 1,
      pendingStatus: "error" as const,
      lastErrorCode: "idempotency_conflict",
    };
    await upsertTaleSyncState(lostWrite);
    const adoption = {
      expectedState: lostWrite,
      contentRev: "3",
      metadataRev: "4",
    };

    await expect(adoptTaleSyncRevisions(adoption)).resolves.toBe(true);
    await expect(getTaleSyncState(lostWrite)).resolves.toMatchObject({
      contentRev: "3",
      metadataRev: "4",
      pendingStatus: "push",
      lastErrorCode: null,
    });
    await expect(adoptTaleSyncRevisions(adoption)).resolves.toBe(false);
    await upsertTaleSyncState(lostWrite);
    await setTaleSyncStatus({ ...lostWrite, pendingStatus: "conflict" });
    await expect(adoptTaleSyncRevisions(adoption)).resolves.toBe(false);
  });

  it("retries tales refused for a full cloud in one account only", async () => {
    applyMigrations(dbState.current!);
    const {
      getTaleSyncState,
      retryCloudFullTaleSyncs,
      upsertSyncProfile,
      upsertTaleSyncState,
    } = await import("./sync.repository");
    await upsertSyncProfile({
      id: "hosted",
      baseUrl: "https://sync.example",
      mode: "hosted",
    });
    const link = async (
      accountId: string,
      pendingStatus: "error" | "push",
      lastErrorCode: string | null,
    ) => {
      const state = {
        profileId: "hosted",
        accountId,
        localTaleId: await createEmptyTale(),
        remoteTaleId: `remote-${accountId}`,
        contentRev: "1",
        metadataRev: "1",
        lastSyncedAt: 1,
        pendingStatus,
        lastErrorCode,
      };
      await upsertTaleSyncState(state);
      return state;
    };
    const full = await link("account-a", "error", "quota_exceeded");
    const tooLarge = await link("account-a", "error", "package_too_large");
    const otherAccount = await link("account-b", "error", "quota_exceeded");

    await retryCloudFullTaleSyncs("hosted", "account-a");

    await expect(getTaleSyncState(full)).resolves.toMatchObject({
      pendingStatus: "push",
      lastErrorCode: null,
    });
    await expect(getTaleSyncState(tooLarge)).resolves.toMatchObject({
      pendingStatus: "error",
      lastErrorCode: "package_too_large",
    });
    await expect(getTaleSyncState(otherAccount)).resolves.toMatchObject({
      pendingStatus: "error",
      lastErrorCode: "quota_exceeded",
    });
  });

  it("rejects turn replacement when requested entry anchors are missing", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, getLogEntries, replaceTurnContainingEntries } =
      await import("./tale.repository");
    const taleId = await createEmptyTale();
    const state = emptyState();
    const session = createTaleSessionState();
    const player = playerEntry("player-1");
    const gm = gmEntry("gm-1");

    await appendTurn(
      taleId,
      { entries: [player, gm], createdAt: 1 },
      state,
      session,
    );

    await expect(
      replaceTurnContainingEntries(
        taleId,
        [],
        { entries: [player, gmEntry("gm-2")], createdAt: 2 },
        state,
        session,
      ),
    ).rejects.toThrow("without entry anchors");

    await expect(
      replaceTurnContainingEntries(
        taleId,
        [player.id, "missing-entry"],
        { entries: [player, gmEntry("gm-2")], createdAt: 2 },
        state,
        session,
      ),
    ).rejects.toThrow("all requested entries");

    expect(
      (await getLogEntries(taleId, 0, 10)).map((entry) => entry.id),
    ).toEqual(["player-1", "gm-1"]);
  });

  it("rejects turn replacement across non-contiguous matched rows", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, getLogEntries, replaceTurnContainingEntries } =
      await import("./tale.repository");
    const taleId = await createEmptyTale();
    const state = emptyState();
    const session = createTaleSessionState();

    await appendTurn(
      taleId,
      { entries: [gmEntry("gm-1")], createdAt: 1 },
      state,
      session,
    );
    await appendTurn(
      taleId,
      { entries: [gmEntry("gm-2")], createdAt: 2 },
      state,
      session,
    );
    await appendTurn(
      taleId,
      { entries: [gmEntry("gm-3")], createdAt: 3 },
      state,
      session,
    );

    await expect(
      replaceTurnContainingEntries(
        taleId,
        ["gm-1", "gm-3"],
        { entries: [gmEntry("gm-replacement")], createdAt: 4 },
        state,
        session,
      ),
    ).rejects.toThrow("non-contiguous");

    expect(
      (await getLogEntries(taleId, 0, 10)).map((entry) => entry.id),
    ).toEqual(["gm-1", "gm-2", "gm-3"]);
  });

  it("persists play operations through product-level service methods", async () => {
    applyMigrations(dbState.current!);
    const { getLogEntries } = await import("./tale.repository");
    const {
      commitTaleTurn,
      completePendingTaleTurn,
      editTaleLogEntry,
      redoTaleLogEntry,
      retryTaleLogEntry,
      retryTaleTurn,
      undoTaleLogToEntryCount,
    } = await import("../services/tale.service");
    const taleId = await createEmptyTale();
    const tale: TaleMutableSnapshot = {
      name: "Iron Valley",
      description: "A local tale.",
      components: [],
      storyCards: [],
      stats: [],
      inventory: [],
      gameMode: GameMode.STORY_TELLER,
      undoStack: [],
    };
    const player = playerEntry("player-1", "Open the door.");
    const gm = gmEntry("gm-1", "The hinges scream.");

    await commitTaleTurn({
      id: taleId,
      tale,
      entries: [player],
      createdAt: 1,
    });
    await completePendingTaleTurn({
      id: taleId,
      tale,
      pendingEntries: [player],
      entries: [player, gm],
      createdAt: 2,
    });

    const editedGm = { ...gm, text: "The hinges scream. " };
    await editTaleLogEntry({
      id: taleId,
      tale,
      entryId: gm.id,
      patch: { text: editedGm.text },
    });

    const continuation = gmEntry("gm-2", "The dark answers.");
    await commitTaleTurn({
      id: taleId,
      tale,
      entries: [continuation],
      createdAt: 3,
    });

    const retriedGm = gmEntry("gm-retry", "The door opens cleanly.");
    await retryTaleTurn({
      id: taleId,
      tale,
      previousEntries: [player, editedGm],
      entries: [player, retriedGm],
      createdAt: 4,
    });

    const retriedContinuation = gmEntry("gm-3", "Fresh air rolls in.");
    await retryTaleLogEntry({
      id: taleId,
      tale,
      previousEntry: continuation,
      replacementEntry: retriedContinuation,
    });

    await undoTaleLogToEntryCount({
      id: taleId,
      tale,
      entryCount: 2,
    });
    await redoTaleLogEntry({
      id: taleId,
      tale,
      entry: retriedContinuation,
      createdAt: 5,
    });

    expect(
      (await getLogEntries(taleId, 0, 10)).map((entry) => [
        entry.id,
        entry.text,
      ]),
    ).toEqual([
      ["player-1", "Open the door."],
      ["gm-retry", "The door opens cleanly."],
      ["gm-3", "Fresh air rolls in."],
    ]);
  });

  it("replaces a retried Story continuation without dropping manual story text", async () => {
    applyMigrations(dbState.current!);
    const {
      appendTurn,
      exportTalePackage,
      getLogEntries,
      replaceLogEntryInTurn,
    } = await import("./tale.repository");
    const taleId = await createEmptyTale();
    const state = emptyState();
    const session = createTaleSessionState();
    const manualStory: LogEntry = {
      id: "manual-story",
      role: LogEntryRole.GM,
      mode: LogEntryMode.STORY,
      text: "\n\nA secret door appears. ",
      chainId: "story-chain",
    };
    const generatedGm: LogEntry = {
      id: "generated-gm",
      role: LogEntryRole.GM,
      mode: LogEntryMode.STORY,
      text: "The room falls silent.",
      chainId: "story-chain",
    };
    const retriedGm: LogEntry = {
      ...generatedGm,
      id: "generated-gm-retry",
      text: "The room answers with a low hum.",
    };

    await appendTurn(
      taleId,
      { entries: [manualStory, generatedGm], createdAt: 1 },
      state,
      session,
    );
    await replaceLogEntryInTurn(
      taleId,
      generatedGm.id,
      retriedGm,
      state,
      session,
    );

    expect(
      (await getLogEntries(taleId, 0, 10)).map((entry) => [
        entry.id,
        entry.text,
      ]),
    ).toEqual([
      ["manual-story", "\n\nA secret door appears. "],
      ["generated-gm-retry", "The room answers with a low hum."],
    ]);

    const exported = await exportTalePackage(taleId);
    expect(exported.turns).toHaveLength(1);
    expect(exported.turns[0].entries.map((entry) => entry.id)).toEqual([
      "manual-story",
      "generated-gm-retry",
    ]);
  });

  it("round-trips package turns without flattening grouping or exporting session data", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, exportTalePackage, importTalePackage } = await import(
      "./tale.repository"
    );
    const taleId = await createEmptyTale();
    const state = emptyState();

    await appendTurn(
      taleId,
      {
        entries: [playerEntry("player-1"), gmEntry("gm-1")],
        createdAt: 10,
      },
      state,
      createTaleSessionState({ undoStack: [gmEntry("undo")] }),
    );
    await appendTurn(
      taleId,
      { entries: [gmEntry("gm-2")], createdAt: 20 },
      state,
      createTaleSessionState({ undoStack: [gmEntry("undo")] }),
    );

    const exported = await exportTalePackage(taleId);
    const importedId = await importTalePackage(exported);
    const reexported = await exportTalePackage(importedId);

    expect(
      exported.turns.map((turn) => turn.entries.map((entry) => entry.id)),
    ).toEqual([["player-1", "gm-1"], ["gm-2"]]);
    expect(
      reexported.turns.map((turn) => turn.entries.map((entry) => entry.id)),
    ).toEqual([["player-1", "gm-1"], ["gm-2"]]);
    expect("session" in exported).toBe(false);
  });

  it("imports packages into split tables while keeping legacy blobs as placeholders", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const { appendTurn, exportTalePackage, importTalePackage, getLogEntries } =
      await import("./tale.repository");
    const taleId = await createEmptyTale();
    await appendTurn(
      taleId,
      { entries: [playerEntry("player-1"), gmEntry("gm-1")], createdAt: 10 },
      emptyState(),
      createTaleSessionState(),
    );

    const importedId = await importTalePackage(await exportTalePackage(taleId));
    const legacyRow = db.raw
      .prepare(
        `SELECT components, story_cards, stats, inventory, log, undo_stack
         FROM tales
         WHERE id = ?`,
      )
      .get(importedId) as Record<string, string>;

    expect(JSON.parse(legacyRow.components)).toEqual([]);
    expect(JSON.parse(legacyRow.story_cards)).toEqual([]);
    expect(JSON.parse(legacyRow.stats)).toEqual([]);
    expect(JSON.parse(legacyRow.inventory)).toEqual([]);
    expect(JSON.parse(legacyRow.log)).toEqual([]);
    expect(JSON.parse(legacyRow.undo_stack)).toEqual([]);
    expect(
      (await getLogEntries(importedId, 0, 10)).map((entry) => entry.id),
    ).toEqual(["player-1", "gm-1"]);
  });

  it("replaces an existing tale from a package without changing its local id", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const {
      appendTurn,
      createTale,
      exportTalePackage,
      getTale,
      replaceTaleWithPackage,
    } = await import("./tale.repository");
    const localId = await createEmptyTale();
    await appendTurn(
      localId,
      { entries: [gmEntry("local-gm", "Local branch.")], createdAt: 10 },
      emptyState(),
      createTaleSessionState({ undoStack: [gmEntry("local-undo")] }),
    );
    const remoteSourceId = await createTale({
      name: "Remote Canon",
      description: "Remote wins.",
      components: [],
      storyCards: [],
      stats: [{ name: "HP", value: 7, range: [0, 10] }],
      inventory: [{ id: "remote-item", name: "Compass" }],
      log: [playerEntry("remote-player"), gmEntry("remote-gm")],
      gameMode: GameMode.STORY_TELLER,
      undoStack: [gmEntry("remote-undo")],
    });

    const remotePackage = await exportTalePackage(remoteSourceId);
    const { enqueueLocalOperation } = await import("@/lib/local-write-queue");
    let open = false;
    let openTale!: () => void;
    const opening = enqueueLocalOperation(
      () =>
        new Promise<void>((resolve) => {
          openTale = () => {
            open = true;
            resolve();
          };
        }),
    );
    await Promise.resolve();
    const automaticPull = replaceTaleWithPackage(localId, remotePackage, {
      canReplace: () => !open,
    });
    openTale();
    await opening;
    expect(await automaticPull).toBe(false);
    expect((await getTale(localId))?.log.map((entry) => entry.id)).toEqual([
      "local-gm",
    ]);

    // Choosing the remote branch explicitly remains available after review.
    expect(await replaceTaleWithPackage(localId, remotePackage)).toBe(true);

    const replaced = await getTale(localId);
    const sessionRow = db.raw
      .prepare("SELECT undo_stack_json FROM tale_sessions WHERE tale_id = ?")
      .get(localId) as { undo_stack_json: string };

    expect(replaced?.id).toBe(localId);
    expect(replaced?.name).toBe("Remote Canon");
    expect(replaced?.description).toBe("Remote wins.");
    expect(replaced?.stats[0].value).toBe(7);
    expect(replaced?.inventory[0].name).toBe("Compass");
    expect(replaced?.log.map((entry) => entry.id)).toEqual([
      "remote-player",
      "remote-gm",
    ]);
    expect(JSON.parse(sessionRow.undo_stack_json)).toEqual([]);
  });

  it("keeps the local cover when a pulled package carries no cover bytes", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const { createTale, exportTalePackage, getTale, replaceTaleWithPackage } =
      await import("./tale.repository");
    const localCover = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const localId = await createEmptyTale(localCover);
    const remoteSourceId = await createTale({
      name: "Remote Canon",
      description: "Pulled from the cloud.",
      components: [],
      storyCards: [],
      stats: [],
      inventory: [],
      log: [gmEntry("remote-gm")],
      gameMode: GameMode.STORY_TELLER,
      undoStack: [],
    });
    const pulled = await exportTalePackage(remoteSourceId);
    expect(pulled.assets).toEqual([]);

    expect(await replaceTaleWithPackage(localId, pulled)).toBe(true);

    const replaced = await getTale(localId);
    expect(replaced?.name).toBe("Remote Canon");
    expect(Array.from(replaced?.thumbnail ?? [])).toEqual(
      Array.from(localCover),
    );

    const newCover = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 2]);
    const withCover = await exportTalePackage(await createEmptyTale(newCover));
    expect(await replaceTaleWithPackage(localId, withCover)).toBe(true);
    expect(Array.from((await getTale(localId))?.thumbnail ?? [])).toEqual(
      Array.from(newCover),
    );
  });

  it("edits log text without replacing current state or session snapshots", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const { appendTurn, getCurrentState, getLogEntries } = await import(
      "./tale.repository"
    );
    const { editTaleLogEntry } = await import("../services/tale.service");
    const taleId = await createEmptyTale();
    const persistedState = createTaleCurrentState({
      components: [],
      storyCards: [],
      stats: [{ name: "HP", value: 12, range: [0, 20] }],
      inventory: [{ id: "item-1", name: "Lantern" }],
    });
    const persistedSession = createTaleSessionState({
      undoStack: [gmEntry("undo-original")],
    });
    const staleSnapshot: TaleMutableSnapshot = {
      name: "Stale",
      description: "Should not replace state.",
      components: [],
      storyCards: [],
      stats: [{ name: "HP", value: 99, range: [0, 100] }],
      inventory: [{ id: "stale-item", name: "Stale item" }],
      gameMode: GameMode.STORY_TELLER,
      undoStack: [gmEntry("undo-stale")],
    };

    await appendTurn(
      taleId,
      { entries: [gmEntry("gm-1", "Before edit.")], createdAt: 1 },
      persistedState,
      persistedSession,
    );
    await editTaleLogEntry({
      id: taleId,
      tale: staleSnapshot,
      entryId: "gm-1",
      patch: { text: "After edit." },
    });

    const currentState = await getCurrentState(taleId);
    const sessionRow = db.raw
      .prepare("SELECT undo_stack_json FROM tale_sessions WHERE tale_id = ?")
      .get(taleId) as { undo_stack_json: string };

    expect((await getLogEntries(taleId, 0, 10))[0].text).toBe("After edit.");
    expect(currentState?.gm.stats[0].value).toBe(12);
    expect(currentState?.gm.inventory[0].name).toBe("Lantern");
    expect(JSON.parse(sessionRow.undo_stack_json)[0].id).toBe("undo-original");
  });

  it("rejects package imports with invalid local content semantics", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, exportTalePackage, importTalePackage } = await import(
      "./tale.repository"
    );
    const taleId = await createEmptyTale();
    await appendTurn(
      taleId,
      { entries: [playerEntry("player-1"), gmEntry("gm-1")], createdAt: 10 },
      emptyState(),
      createTaleSessionState(),
    );
    await appendTurn(
      taleId,
      { entries: [gmEntry("gm-2")], createdAt: 20 },
      emptyState(),
      createTaleSessionState(),
    );
    const exported = await exportTalePackage(taleId);

    await expect(
      importTalePackage({
        ...exported,
        turns: [{ ...exported.turns[0], seq: 2 }],
      }),
    ).rejects.toThrow("contiguous");

    await expect(
      importTalePackage({
        ...exported,
        turns: [{ ...exported.turns[0], entries: [] }],
      }),
    ).rejects.toThrow("at least one log entry");

    await expect(
      importTalePackage({
        ...exported,
        turns: [exported.turns[0], { ...exported.turns[0], seq: 2 }],
      }),
    ).rejects.toThrow("unique ids");

    await expect(
      importTalePackage({
        ...exported,
        turns: [
          exported.turns[0],
          {
            ...exported.turns[1],
            entries: [
              {
                ...exported.turns[1].entries[0],
                id: exported.turns[0].entries[0].id,
              },
            ],
          },
        ],
      }),
    ).rejects.toThrow("log entries must have unique ids");

    await expect(
      importTalePackage({
        ...exported,
        tale: { ...exported.tale, thumbnailAssetId: "missing-thumbnail" },
      }),
    ).rejects.toThrow("thumbnail asset is missing");
  });

  it("loads long tale windows and list summaries from indexed turn rows", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const { getLogCount, getTalePlayLoad, getTales, replaceTurns } =
      await import("./tale.repository");
    const taleId = await createEmptyTale();
    const turns = Array.from({ length: 240 }, (_, index) => {
      const seq = index + 1;
      const entries =
        seq % 3 === 0
          ? [playerEntry(`player-${seq}`), gmEntry(`gm-${seq}`)]
          : [gmEntry(`gm-${seq}`)];
      return {
        id: `turn-${seq}`,
        seq,
        entries,
        createdAt: 1000 + seq,
      };
    });
    const expectedCount = turns.reduce(
      (sum, turn) => sum + turn.entries.length,
      0,
    );

    await replaceTurns(taleId, turns);

    expect(await getLogCount(taleId)).toBe(expectedCount);
    const tale = await getTalePlayLoad(taleId, {
      logStart: expectedCount - 10,
      logLimit: 10,
    });
    const summaries = await getTales(1, 10);
    const summaryRow = db.raw
      .prepare(
        `SELECT log_count, last_log_entry_json
         FROM tales
         WHERE id = ?`,
      )
      .get(taleId) as {
      log_count: number;
      last_log_entry_json: string;
    };

    expect(tale?.log.map((entry) => entry.id)).toEqual(
      turns.flatMap((turn) => turn.entries.map((entry) => entry.id)).slice(-10),
    );
    expect(summaryRow.log_count).toBe(expectedCount);
    expect(JSON.parse(summaryRow.last_log_entry_json).id).toBe("gm-240");
    expect(summaries.data[0].logCount).toBe(expectedCount);
    expect(summaries.data[0].lastLogEntry?.id).toBe("gm-240");
  });

  it("serializes overlapping local writes without nested transactions", async () => {
    applyMigrations(dbState.current!);
    const { appendTurn, getLogEntries, replaceCurrentState } = await import(
      "./tale.repository"
    );
    const taleId = await createEmptyTale();
    const state = emptyState();
    const session = createTaleSessionState();

    await Promise.all([
      appendTurn(
        taleId,
        { entries: [playerEntry("player-1"), gmEntry("gm-1")], createdAt: 1 },
        state,
        session,
      ),
      replaceCurrentState(taleId, state, session),
      appendTurn(
        taleId,
        { entries: [gmEntry("gm-2")], createdAt: 2 },
        state,
        session,
      ),
    ]);

    expect(
      (await getLogEntries(taleId, 0, 10)).map((entry) => entry.id),
    ).toEqual(["player-1", "gm-1", "gm-2"]);
  });

  it("keeps turns contiguous when replacing or trimming them anywhere in a tale", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const {
      appendTurn,
      getLogEntries,
      replaceTurnContainingEntries,
      trimLogToEntryCount,
    } = await import("./tale.repository");
    const taleId = await createEmptyTale();
    const state = emptyState();
    const session = createTaleSessionState();
    let turns: string[][] = [];
    let nextId = 0;
    const newIds = (count: number) =>
      Array.from({ length: count }, () => `entry-${nextId++}`);

    const expectStoredTurns = async () => {
      const rows = db.raw
        .prepare(
          `SELECT seq, entry_start_index, entry_count, entries_json
           FROM tale_turns WHERE tale_id = ? ORDER BY seq`,
        )
        .all(taleId) as Array<{
        seq: number;
        entry_start_index: number;
        entry_count: number;
        entries_json: string;
      }>;
      let start = 0;
      expect(
        rows.map((row) => [
          row.seq,
          row.entry_start_index,
          row.entry_count,
          JSON.parse(row.entries_json).map((entry: LogEntry) => entry.id),
        ]),
      ).toEqual(
        turns.map((ids, index) => {
          const expected = [index + 1, start, ids.length, ids];
          start += ids.length;
          return expected;
        }),
      );
      expect(
        (await getLogEntries(taleId, 0, 100)).map((entry) => entry.id),
      ).toEqual(turns.flat());
      expect(
        db.raw.prepare("SELECT log_count FROM tales WHERE id = ?").get(taleId),
      ).toEqual({ log_count: turns.flat().length });
    };

    for (const size of [2, 1, 3, 2, 1, 2, 2, 1]) {
      const ids = newIds(size);
      await appendTurn(
        taleId,
        { entries: ids.map((id) => gmEntry(id)), createdAt: nextId },
        state,
        session,
      );
      turns.push(ids);
    }
    await expectStoredTurns();

    // [first turn, turns replaced, entries in the replacement]
    for (const [start, length, size] of [
      [3, 3, 1],
      [0, 1, 3],
      [2, 1, 1],
      [1, 2, 4],
      [3, 2, 2],
      [0, 3, 1],
    ]) {
      const replaced = turns.slice(start, start + length);
      const ids = [replaced[0][0], ...newIds(size - 1)];
      await replaceTurnContainingEntries(
        taleId,
        replaced.flat(),
        { entries: ids.map((id) => gmEntry(id)), createdAt: nextId },
        state,
        session,
      );
      turns.splice(start, length, ids);
      await expectStoredTurns();
    }

    for (const count of [7, 5, 4, 1]) {
      await trimLogToEntryCount(taleId, count, state, session);
      const kept: string[][] = [];
      for (const ids of turns) {
        const room = count - kept.flat().length;
        if (room > 0) kept.push(ids.slice(0, room));
      }
      turns = kept;
      await expectStoredTurns();
    }
  });

  it("costs the same to play at the end of a short or a long tale", async () => {
    const db = dbState.current!;
    applyMigrations(db);
    const { getLogEntries, replaceTurns } = await import("./tale.repository");
    const service = await import("../services/tale.service");
    const tale: TaleMutableSnapshot = {
      name: "Iron Valley",
      description: "A local tale.",
      components: [],
      storyCards: [],
      stats: [],
      inventory: [],
      gameMode: GameMode.STORY_TELLER,
      undoStack: [],
    };

    let work = { statements: 0, rowsRead: 0, coverReads: 0 };
    const { execute, select } = db;
    db.execute = async (sql, params) => {
      work.statements += 1;
      return execute(sql, params);
    };
    db.select = async <T>(sql: string, params?: SqlParam[]) => {
      const rows = (await select(sql, params)) as Record<string, unknown>[];
      work.statements += 1;
      work.rowsRead += rows.length;
      work.coverReads += rows.filter((row) => "thumbnail_data" in row).length;
      return rows as T;
    };
    const totalChanges = () =>
      (
        db.raw.prepare("SELECT total_changes() AS rows").get() as {
          rows: number;
        }
      ).rows;

    const playAtTheEnd = async (turnCount: number) => {
      const taleId = await createEmptyTale(new Uint8Array(4096));
      await replaceTurns(
        taleId,
        Array.from({ length: turnCount }, (_, index) => ({
          id: `${taleId}-${index}`,
          seq: index + 1,
          entries: [playerEntry(`p-${index}`), gmEntry(`g-${index}`)],
          createdAt: index,
        })),
      );
      // Older turns hold invalid JSON, so a write that reads them fails.
      db.raw
        .prepare(
          "UPDATE tale_turns SET entries_json = 'invalid' WHERE tale_id = ? AND seq <= ?",
        )
        .run(taleId, turnCount - 4);
      const player = playerEntry("player", "Open the door.");
      const gm = gmEntry("gm", "The hinges scream.");
      const retried = gmEntry("gm-retry", "The door opens.");
      const continuation = gmEntry("gm-2", "Dust falls.");
      const retriedContinuation = gmEntry("gm-3", "Light spills in.");

      work = { statements: 0, rowsRead: 0, coverReads: 0 };
      const changesBefore = totalChanges();
      await service.commitTaleTurn({ id: taleId, tale, entries: [player] });
      await service.completePendingTaleTurn({
        id: taleId,
        tale,
        pendingEntries: [player],
        entries: [player, gm],
      });
      await service.retryTaleTurn({
        id: taleId,
        tale,
        previousEntries: [player, gm],
        entries: [player, retried],
      });
      await service.commitTaleTurn({
        id: taleId,
        tale,
        entries: [continuation],
      });
      await service.retryTaleLogEntry({
        id: taleId,
        tale,
        previousEntry: continuation,
        replacementEntry: retriedContinuation,
      });
      await service.editTaleLogEntry({
        id: taleId,
        tale,
        entryId: retried.id,
        patch: { text: "The door swings open." },
      });
      await service.undoTaleLogToEntryCount({
        id: taleId,
        tale,
        entryCount: turnCount * 2 + 2,
      });
      await service.redoTaleLogEntry({
        id: taleId,
        tale,
        entry: retriedContinuation,
      });
      const measured = { ...work, rowsWritten: totalChanges() - changesBefore };

      expect(
        (await getLogEntries(taleId, turnCount * 2, 10)).map((entry) => [
          entry.id,
          entry.text,
        ]),
      ).toEqual([
        ["player", "Open the door."],
        ["gm-retry", "The door swings open."],
        ["gm-3", "Light spills in."],
      ]);
      return measured;
    };

    const short = await playAtTheEnd(3);
    expect(short.coverReads).toBe(0);
    expect(await playAtTheEnd(400)).toEqual(short);
  });
});

describe("stored tale cover upload", () => {
  const profile: SyncProfile = {
    id: "cloud",
    accountId: "account",
    baseUrl: "https://sync.example",
    mode: "hosted",
  };
  const capabilities: SyncCapabilities = {
    server: "hakawati-cloud",
    apiVersion: "1",
    minimumClientVersion: "0.15.2",
    compatibility: { state: "compatible" },
    cloudSaveProtocol: 1,
    features: {
      sync: { state: "available" },
      catalogRead: { state: "available" },
      coverStorage: { state: "available" },
      publishing: { state: "available" },
    },
    limits: { maxPackageBytes: 1024, maxStateBytes: 1024 },
    scenarioCatalog: { packageFormatVersion: 1, thumbnailUploads: "enabled" },
  };

  beforeEach(() => {
    dbState.current = createAdapter();
    applyMigrations(dbState.current);
    vi.stubGlobal("Blob", NodeBlob);
    vi.stubGlobal("crypto", webcrypto);
    // jsdom cannot decode or encode images. Keep the actual signature inspection,
    // MIME handling, export, upload, and sync bookkeeping; stub only browser APIs.
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({
        width: 1,
        height: 1,
        close: vi.fn(),
      })),
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    coverUploadHttp.fetch.mockReset().mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    dbState.current?.close();
    dbState.current = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function transportFixture() {
    return {
      get: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      post: vi.fn(async (path: string, _body: unknown, _options?: unknown) => {
        if (path === "/v1/assets/cover-upload-intents") {
          return {
            asset: { assetId: "remote-cover" },
            upload: { url: "https://upload.example/cover", method: "PUT" },
          };
        }
        if (path === "/v1/assets/remote-cover/complete") return {};
        if (path === "/v1/tales") {
          return { id: "remote-tale", contentRev: 1, metadataRev: 1 };
        }
        throw new Error(`Unexpected upload request: ${path}`);
      }),
    };
  }

  it("uploads a PNG cover exported from SQLite with its actual MIME type", async () => {
    const { exportTalePackage } = await import("./tale.repository");
    const { getTaleSyncState } = await import("./sync.repository");
    const { uploadTalePackage } = await import("@/services/sync");
    const bytes = new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const localTaleId = await createEmptyTale(bytes);
    const transport = transportFixture();

    await uploadTalePackage({
      profile,
      transport,
      localTaleId,
      capabilities,
      idempotencyKey: "covered-tale",
    });

    expect((await exportTalePackage(localTaleId)).assets[0].contentType).toBe(
      "image/png",
    );
    expect(transport.post).toHaveBeenNthCalledWith(
      1,
      "/v1/assets/cover-upload-intents",
      expect.objectContaining({
        contentType: "image/png",
        byteSize: bytes.length,
      }),
    );
    const uploaded = coverUploadHttp.fetch.mock.calls[0][1].body as Blob;
    expect(uploaded.type).toBe("image/png");
    expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(bytes);
    expect(transport.post).toHaveBeenNthCalledWith(
      3,
      "/v1/tales",
      expect.objectContaining({
        package: expect.objectContaining({
          tale: expect.objectContaining({ coverAssetId: "remote-cover" }),
          assets: [],
        }),
      }),
      { idempotencyKey: "covered-tale" },
    );
    expect(
      await getTaleSyncState({
        profileId: profile.id,
        accountId: profile.accountId,
        localTaleId,
      }),
    ).toMatchObject({ remoteTaleId: "remote-tale", pendingStatus: "idle" });
  });

  it.each([
    [
      "unsupported GIF",
      new TextEncoder().encode("GIF89a"),
      "JPEG, PNG, or WebP",
    ],
    [
      "truncated PNG",
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      "invalid",
    ],
  ])(
    "rejects a stored %s before sending uploads",
    async (_name, bytes, error) => {
      const { uploadTalePackage } = await import("@/services/sync");
      const localTaleId = await createEmptyTale(bytes as Uint8Array);
      const transport = transportFixture();

      await expect(
        uploadTalePackage({
          profile,
          transport,
          localTaleId,
          capabilities,
          idempotencyKey: "invalid-cover",
        }),
      ).rejects.toThrow(error as string);
      expect(transport.post).not.toHaveBeenCalled();
      expect(coverUploadHttp.fetch).not.toHaveBeenCalled();
    },
  );
});

describe("Hakawati storage", () => {
  beforeEach(() => {
    dbState.current = createAdapter();
    applyMigrations(dbState.current);
  });

  afterEach(() => {
    dbState.current?.close();
    dbState.current = null;
  });

  async function taleWithTurns(turns: LogEntry[][]) {
    const { appendTurn } = await import("./tale.repository");
    const taleId = await createEmptyTale();
    for (const [index, entries] of turns.entries()) {
      await appendTurn(
        taleId,
        { entries, createdAt: index + 1 },
        emptyState(),
        createTaleSessionState(),
      );
    }
    return taleId;
  }

  async function legacyTale(log: LogEntry[]) {
    const taleId = await createEmptyTale();
    const db = dbState.current!.raw;
    db.prepare("DELETE FROM tale_states WHERE tale_id = ?").run(taleId);
    db.prepare("UPDATE tales SET log = ? WHERE id = ?").run(
      JSON.stringify(log),
      taleId,
    );
    return taleId;
  }

  const taleWithStory = () =>
    taleWithTurns([
      [
        playerEntry("p1", "We meet Mara at the docks"),
        gmEntry("g1", "Mara smiles"),
      ],
      [gmEntry("g2", "The docks burn")],
      [playerEntry("p2", "Ask MARA about the docks")],
    ]);

  it("finds passages containing every word, newest first", async () => {
    const { searchLogEntries } = await import("./tale.repository");
    const taleId = await taleWithStory();
    const found = await searchLogEntries(taleId, "mara  Docks", 10);
    expect(found.map(({ index, entry }) => [index, entry.id])).toEqual([
      [3, "p2"],
      [0, "p1"],
    ]);
    expect(await searchLogEntries(taleId, "docks", 1)).toHaveLength(1);
    expect(await searchLogEntries(taleId, "   ", 10)).toEqual([]);
  });

  it("finds a phrase in passages before a point in the story, newest first", async () => {
    const { searchLogText } = await import("./tale.repository");
    const taleId = await taleWithStory();
    const found = await searchLogText(taleId, " the DOCKS ", 4, 10);
    expect(found.map(({ index, entry }) => [index, entry.id])).toEqual([
      [3, "p2"],
      [2, "g2"],
      [0, "p1"],
    ]);
    expect(
      (await searchLogText(taleId, "docks burn", 4, 10)).map(
        ({ entry }) => entry.id,
      ),
    ).toEqual(["g2"]);
    expect(
      (await searchLogText(taleId, "docks", 3, 10)).map(
        ({ entry }) => entry.id,
      ),
    ).toEqual(["g2", "p1"]);
    expect(await searchLogText(taleId, "docks", 4, 1)).toHaveLength(1);
    expect(await searchLogText(taleId, "mara docks", 4, 10)).toEqual([]);
    expect(await searchLogText(taleId, "docks", 0, 10)).toEqual([]);
  });

  it.each(["split", "legacy"])(
    "ignores case beyond ASCII in %s storage",
    async (format) => {
      const { searchLogEntries, searchLogText } = await import(
        "./tale.repository"
      );
      const log = [
        playerEntry("p1", "Émile asks Иван about the docks"),
        gmEntry("g1", "ÉMILE waves"),
        gmEntry("g2", "иван nods at the DOCKS"),
        gmEntry("g3", "Rain"),
      ];
      const taleId =
        format === "split"
          ? await taleWithTurns(log.map((entry) => [entry]))
          : await legacyTale(log);
      const ids = (found: Array<{ entry: LogEntry }>) =>
        found.map(({ entry }) => entry.id);

      expect(ids(await searchLogText(taleId, "émile", 4, 10))).toEqual([
        "g1",
        "p1",
      ]);
      expect(ids(await searchLogText(taleId, " ИВАН ", 4, 10))).toEqual([
        "g2",
        "p1",
      ]);
      expect(ids(await searchLogText(taleId, "иван", 4, 1))).toEqual(["g2"]);
      expect(ids(await searchLogText(taleId, "иван", 2, 10))).toEqual(["p1"]);
      expect(ids(await searchLogEntries(taleId, "ИВАН docks", 10))).toEqual([
        "g2",
        "p1",
      ]);
      expect(ids(await searchLogEntries(taleId, "waves émile", 10))).toEqual([
        "g1",
      ]);
      expect(ids(await searchLogEntries(taleId, "émile", 1))).toEqual(["g1"]);
    },
  );

  it("finds passages' places in the story in one lookup", async () => {
    const { findLogEntries } = await import("./tale.repository");
    const taleId = await taleWithStory();
    const found = await findLogEntries(taleId, ["g2", "p1", "missing", "g2"]);
    expect(found.map(({ index, entry }) => [index, entry.id]).sort()).toEqual([
      [0, "p1"],
      [2, "g2"],
    ]);
    expect(await findLogEntries(taleId, [])).toEqual([]);
  });

  it("searches tales by name or description, and reads chosen ones", async () => {
    const { createTale, getTales, getTaleHeads } = await import(
      "./tale.repository"
    );
    const first = await createEmptyTale();
    const second = await createTale({
      name: "Pirate Coast",
      description: "A local tale.",
      components: [],
      storyCards: [],
      stats: [],
      inventory: [],
      log: [],
      gameMode: GameMode.STORY_TELLER,
      undoStack: [],
    });
    const named = await getTales(1, 10, "  PIRATE ");
    expect(named.total).toBe(1);
    expect(named.data.map((tale) => tale.id)).toEqual([second]);
    expect((await getTales(1, 10, "local tale")).total).toBe(2);
    expect((await getTales(1, 10)).total).toBe(2);
    expect(
      (await getTaleHeads([first, "missing"])).map((tale) => tale.id),
    ).toEqual([first]);
  });

  it("keeps chats in order and removes a tale's chats with the tale", async () => {
    const { deleteTale } = await import("./tale.repository");
    const chats = await import("./assistant.repository");
    const taleId = await createEmptyTale();
    await chats.createAssistantThread({
      id: "tale-chat",
      taleId,
      title: "About Mara",
      createdAt: 1,
      updatedAt: 1,
    });
    await chats.createAssistantThread({
      id: "general",
      taleId: null,
      title: "Ideas",
      createdAt: 2,
      updatedAt: 2,
    });
    const first = await chats.appendAssistantMessage({
      id: "m1",
      threadId: "tale-chat",
      role: "user",
      content: "Who is Mara?",
      createdAt: 10,
    });
    const second = await chats.appendAssistantMessage({
      id: "m2",
      threadId: "tale-chat",
      role: "assistant",
      content: "A smuggler.",
      thinking: "Check the card.",
      turn: [{ role: "assistant", content: "A smuggler." }],
      activity: [{ tool: "search_log", detail: "Mara" }],
      status: "paused",
      createdAt: 11,
    });
    expect([first.seq, second.seq]).toEqual([1, 2]);
    expect(await chats.listAssistantMessages("tale-chat")).toEqual([
      { ...first },
      { ...second },
    ]);
    await deleteTale(taleId);
    expect((await chats.listAssistantThreads()).map((t) => t.id)).toEqual([
      "general",
    ]);
    expect(await chats.listAssistantMessages("tale-chat")).toEqual([]);
  });
});

describe("story memory storage", () => {
  beforeEach(() => {
    dbState.current = createAdapter();
    applyMigrations(dbState.current);
  });

  afterEach(() => {
    dbState.current?.close();
    dbState.current = null;
  });

  async function taleWithTurns(count: number) {
    const { appendTurn } = await import("./tale.repository");
    const taleId = await createEmptyTale();
    for (let i = 0; i < count; i += 1) {
      await appendTurn(
        taleId,
        {
          entries: [playerEntry(`p${i}`), gmEntry(`g${i}`, `Scene ${i}.`)],
          createdAt: i + 1,
        },
        emptyState(),
        createTaleSessionState(),
      );
    }
    return taleId;
  }

  const saveVersion = (taleId: string) =>
    (
      dbState
        .current!.raw.prepare("SELECT save_version FROM tales WHERE id = ?")
        .get(taleId) as { save_version: number }
    ).save_version;

  it("writes chapters conditionally and folds older chapters atomically", async () => {
    const { applyStoryMemoryWrites, getStoryMemoryChapters, getTalePlayLoad } =
      await import("./tale.repository");
    const taleId = await taleWithTurns(4);
    const before = saveVersion(taleId);

    const applied = await applyStoryMemoryWrites(
      taleId,
      [
        {
          entryId: "g1",
          expected: undefined,
          next: { fromId: "p0", text: "First stretch." },
        },
        {
          entryId: "g2",
          expected: { fromId: "p2", text: "Wrong expected." },
          next: { fromId: "p2", text: "Should skip." },
        },
        {
          entryId: "g3",
          expected: undefined,
          next: { fromId: "p2", text: "Second stretch." },
        },
      ],
      { indexRange: [0, 7] },
    );

    expect(applied).toEqual(["g1", "g3"]);
    expect(saveVersion(taleId)).toBe(before + 1);
    expect(await getStoryMemoryChapters(taleId)).toEqual([
      {
        endEntryId: "g1",
        endIndex: 3,
        fromId: "p0",
        startIndex: 0,
        text: "First stretch.",
      },
      {
        endEntryId: "g3",
        endIndex: 7,
        fromId: "p2",
        startIndex: 4,
        text: "Second stretch.",
      },
    ]);

    // Fold both chapters into g3 and clear g1 in one transaction.
    const folded = await applyStoryMemoryWrites(taleId, [
      {
        entryId: "g1",
        expected: { fromId: "p0", text: "First stretch." },
        next: undefined,
      },
      {
        entryId: "g3",
        expected: { fromId: "p2", text: "Second stretch." },
        next: { fromId: "p0", text: "Folded earlier story.", folded: true },
      },
    ]);
    expect(folded).toEqual(["g1", "g3"]);

    const loaded = await getTalePlayLoad(taleId, { logLimit: 2 });
    expect(loaded?.oldestLoadedIndex).toBe(6);
    expect(loaded?.memoryChapters).toEqual([
      {
        endEntryId: "g3",
        endIndex: 7,
        fromId: "p0",
        startIndex: 0,
        text: "Folded earlier story.",
        folded: true,
      },
    ]);

    expect(
      await applyStoryMemoryWrites(
        taleId,
        [
          {
            entryId: "g0",
            expected: undefined,
            next: { fromId: "p0", text: "Blocked." },
          },
        ],
        { canWrite: () => false },
      ),
    ).toEqual([]);
  });

  it("marks an enclosing chapter stale on meaningful GM or player edits while keeping its text", async () => {
    const { applyStoryMemoryWrites, getStoryMemoryChapters, updateLogEntry } =
      await import("./tale.repository");
    const taleId = await taleWithTurns(3);
    await applyStoryMemoryWrites(taleId, [
      {
        entryId: "g1",
        expected: undefined,
        next: { fromId: "p0", text: "Opening stretch." },
      },
    ]);

    // Whitespace-only edit does not mark stale.
    await updateLogEntry(taleId, "g0", { text: "Scene 0. " });
    expect((await getStoryMemoryChapters(taleId))[0].stale).toBeUndefined();

    // Meaningful edit on a player passage inside the chapter marks it stale and keeps text.
    await updateLogEntry(taleId, "p1", { text: "I take a different road." });
    expect(await getStoryMemoryChapters(taleId)).toEqual([
      {
        endEntryId: "g1",
        endIndex: 3,
        fromId: "p0",
        startIndex: 0,
        text: "Opening stretch.",
        stale: true,
      },
    ]);
  });

  it("relocates and marks stale if a chapter anchor entry is deleted", async () => {
    const { applyStoryMemoryWrites, deleteLogEntries, getStoryMemoryChapters } =
      await import("./tale.repository");
    const taleId = await taleWithTurns(2);
    await applyStoryMemoryWrites(taleId, [
      {
        entryId: "g1",
        expected: undefined,
        next: { fromId: "p0", text: "Opening stretch." },
      },
    ]);

    await deleteLogEntries(taleId, ["g1"]);
    expect(await getStoryMemoryChapters(taleId)).toEqual([
      {
        endEntryId: "p1",
        endIndex: 2,
        fromId: "p0",
        startIndex: 0,
        text: "Opening stretch.",
        stale: true,
      },
    ]);
  });

  it("keeps story memory through a cloud package round trip", async () => {
    const {
      applyStoryMemoryWrites,
      exportTalePackage,
      getStoryMemoryChapters,
      importTalePackage,
    } = await import("./tale.repository");
    const taleId = await taleWithTurns(2);
    await applyStoryMemoryWrites(taleId, [
      {
        entryId: "g1",
        expected: undefined,
        next: { fromId: "p0", text: "Opening stretch." },
      },
    ]);

    const importedId = await importTalePackage(await exportTalePackage(taleId));
    expect(await getStoryMemoryChapters(importedId)).toEqual([
      {
        endEntryId: "g1",
        endIndex: 3,
        fromId: "p0",
        startIndex: 0,
        text: "Opening stretch.",
      },
    ]);
  });
});
