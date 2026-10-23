import pg, { type PoolClient } from "pg";
import { readFileSync } from "node:fs";
import type { Database, Room, Round, RoundData, Scheme } from "../src/domain/types";
import { emptyDatabase } from "../src/domain/store";
import { validateDatabase } from "../src/data/validation";

export type DbClient = PoolClient;
let pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not configured");
  let url: URL;
  try { url = new URL(connectionString); }
  catch { throw new Error("DATABASE_URL is invalid"); }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:")
    throw new Error("DATABASE_URL must be a PostgreSQL URL");
  const ca = process.env.DATABASE_CA_CERT_PATH
    ? readFileSync(process.env.DATABASE_CA_CERT_PATH, "utf8")
    : process.env.DATABASE_CA_CERT?.replace(/\\n/g, "\n");
  // Supabase's transaction pooler is intended for short-lived serverless
  // invocations. pg only uses named prepared statements when a query names one.
  return (pool ??= new pg.Pool({
    // Pass parsed fields separately. This also prevents connection-string SSL
    // parameters from overriding certificate and hostname verification.
    host: url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    max: 1,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    ssl: { rejectUnauthorized: true, servername: url.hostname, ...(ca ? { ca } : {}) },
  }));
}

export async function transaction<T>(work: (client: DbClient) => Promise<T>, readOnly = false): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* connection is already broken */ }
    throw error;
  } finally {
    client.release();
  }
}

const iso = (value: Date | string): string => new Date(value).toISOString();
const orderedIds = (row: Record<string, string>) =>
  [row.player_1_id, row.player_2_id, row.player_3_id, row.player_4_id, row.player_5_id];
const score = (value: string | number) => Number(value);

export async function loadDatabase(client: DbClient): Promise<Database> {
  const db = emptyDatabase();
  const state = await client.query("select revision from public.scorekeeper_state where id = true");
  if (state.rowCount !== 1) throw new Error("Database revision row is missing");
  db.revision = Number(state.rows[0].revision);
  const players = await client.query("select * from public.players order by created_at, id");
  const schemes = await client.query("select * from public.scheme_versions order by created_at, scheme_id, version");
  const rooms = await client.query("select * from public.rooms order by created_at, id");
  const memberships = await client.query("select * from public.room_membership_versions order by room_id, version");
  const configs = await client.query("select * from public.room_config_versions order by room_id, version");
  const rounds = await client.query("select * from public.rounds order by created_at, id");
  const roundPlayers = await client.query("select * from public.round_players order by round_id, seat_index");
  const revisions = await client.query("select * from public.round_revisions order by round_id, previous_version");
  db.players = players.rows.map((p) => ({ id: p.id, name: p.name, active: p.active, createdAt: iso(p.created_at) }));
  db.schemes = schemes.rows.map((s) => s.scheme_snapshot as Scheme);
  const schemeFor = (id: string, version: number): Scheme => {
    const scheme = db.schemes.find((s) => s.id === id && s.version === version);
    if (!scheme) throw new Error("Room references a missing scheme version");
    return scheme;
  };
  db.rooms = rooms.rows.map((r) => {
    const memberRows = memberships.rows.filter((m) => m.room_id === r.id);
    const configRows = configs.rows.filter((c) => c.room_id === r.id);
    const currentMembers = memberRows.find((m) => m.version === r.current_membership_version);
    const currentConfig = configRows.find((c) => c.version === r.current_config_version);
    if (!currentMembers || !currentConfig) throw new Error("Room version reference is missing");
    const room: Room = {
      id: r.id, name: r.name, gameType: r.game_type, status: r.status,
      createdAt: iso(r.created_at),
      ...(r.ended_at ? { endedAt: iso(r.ended_at) } : {}),
      ...(r.archived_at ? { archivedAt: iso(r.archived_at) } : {}),
      currentPlayerIds: orderedIds(currentMembers),
      memberships: memberRows.map((m) => ({ at: iso(m.changed_at), playerIds: orderedIds(m) })),
      scheme: schemeFor(currentConfig.scheme_id, currentConfig.scheme_version),
      mode: currentConfig.mode,
      configHistory: configRows.map((c) => ({
        at: iso(c.changed_at), scheme: schemeFor(c.scheme_id, c.scheme_version), mode: c.mode,
      })),
    };
    return room;
  });
  db.rounds = rounds.rows.map((r) => {
    const seats = roundPlayers.rows.filter((p) => p.round_id === r.id);
    const history = revisions.rows.filter((h) => h.round_id === r.id);
    const round: Round = {
      id: r.id, roomId: r.room_id, gameType: r.game_type, number: r.number,
      createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
      ...(r.revoked_at ? { revokedAt: iso(r.revoked_at), revokeReason: r.revoke_reason } : {}),
      playerIds: seats.map((p) => p.player_id),
      playerNames: Object.fromEntries(seats.map((p) => [p.player_id, p.player_name_snapshot])),
      emperorId: r.emperor_id, guardId: r.guard_id,
      order: [...seats].sort((a, b) => a.finish_rank - b.finish_rank).map((p) => p.player_id),
      outcome: r.outcome, scheme: r.scheme_snapshot, mode: r.mode,
      ruleVersion: r.rule_version,
      autoScores: Object.fromEntries(seats.map((p) => [p.player_id, score(p.auto_score)])),
      finalScores: Object.fromEntries(seats.map((p) => [p.player_id, score(p.final_score)])),
      adjustmentReason: r.adjustment_reason,
      revisions: history.map((h) => ({ at: iso(h.edited_at), reason: h.reason, previous: h.previous_data as RoundData })),
    };
    return round;
  });
  validateDatabase(db);
  return db;
}

function schemeKey(s: Scheme) { return `${s.id}:${s.version}`; }
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function saveChanges(client: DbClient, before: Database, after: Database): Promise<void> {
  // The domain action has already validated the complete resulting snapshot.
  const oldPlayers = new Map(before.players.map((p) => [p.id, p]));
  for (const p of after.players) {
    const old = oldPlayers.get(p.id);
    if (!old) await client.query(
      "insert into public.players(id, name, active, created_at) values($1,$2,$3,$4)",
      [p.id, p.name, p.active, p.createdAt],
    );
    else if (!equal(old, p)) await client.query(
      "update public.players set name=$2, active=$3 where id=$1",
      [p.id, p.name, p.active],
    );
  }
  for (const p of before.players) if (!after.players.some((next) => next.id === p.id))
    await client.query("delete from public.players where id=$1", [p.id]);

  const oldSchemes = new Set(before.schemes.map(schemeKey));
  for (const s of after.schemes) if (!oldSchemes.has(schemeKey(s))) await client.query(
    `insert into public.scheme_versions
     (scheme_id, version, name, game_type, scheme_snapshot, created_at)
     values($1,$2,$3,$4,$5,$6)`,
    [s.id, s.version, s.name, s.gameType, s, s.createdAt],
  );

  const oldRooms = new Map(before.rooms.map((r) => [r.id, r]));
  for (const r of after.rooms) {
    const old = oldRooms.get(r.id);
    if (!old) await client.query(
      `insert into public.rooms
       (id, name, game_type, status, created_at, ended_at, current_membership_version, current_config_version)
       values($1,$2,$3,$4,$5,$6,$7,$8)`,
      [r.id, r.name, r.gameType, r.status, r.createdAt, r.endedAt ?? null, r.memberships.length, r.configHistory.length],
    );
    const membershipStart = old?.memberships.length ?? 0;
    for (let i = membershipStart; i < r.memberships.length; i++) {
      const m = r.memberships[i];
      await client.query(
        `insert into public.room_membership_versions
         (room_id, version, changed_at, player_1_id, player_2_id, player_3_id, player_4_id, player_5_id)
         values($1,$2,$3,$4,$5,$6,$7,$8)`,
        [r.id, i + 1, m.at, ...m.playerIds],
      );
    }
    const configStart = old?.configHistory.length ?? 0;
    for (let i = configStart; i < r.configHistory.length; i++) {
      const c = r.configHistory[i];
      await client.query(
        `insert into public.room_config_versions
         (room_id, version, changed_at, scheme_id, scheme_version, mode)
         values($1,$2,$3,$4,$5,$6)`,
        [r.id, i + 1, c.at, c.scheme.id, c.scheme.version, c.mode],
      );
    }
    if (old && !equal(old, r)) {
      const current = (await client.query("select current_membership_version,current_config_version from public.rooms where id=$1",[r.id])).rows[0];
      await client.query(
        `update public.rooms set name=$2, status=$3, ended_at=$4,
         current_membership_version=$5, current_config_version=$6, archived_at=$7 where id=$1`,
        [r.id, r.name, r.status, r.endedAt ?? null,
          r.memberships.length > old.memberships.length ? r.memberships.length : current.current_membership_version,
          r.configHistory.length > old.configHistory.length ? r.configHistory.length : current.current_config_version, r.archivedAt ?? null],
      );
    }
  }

  const oldRounds = new Map(before.rounds.map((r) => [r.id, r]));
  for (const r of after.rounds) {
    const old = oldRounds.get(r.id);
    if (!old) {
      const room = after.rooms.find((room) => room.id === r.roomId);
      if (!room) throw new Error("Round room is missing");
      const current = (await client.query("select current_membership_version,current_config_version from public.rooms where id=$1",[room.id])).rows[0];
      await client.query(
        `insert into public.rounds
         (id, room_id, number, game_type, membership_version, config_version, rule_version,
          scheme_id, scheme_version, scheme_snapshot, mode, emperor_id, guard_id, outcome,
          adjustment_reason, created_at, updated_at)
         values($1,$2,$3,$4,$5,$6,$17,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [r.id, r.roomId, r.number, r.gameType, current.current_membership_version, current.current_config_version,
          r.scheme.id, r.scheme.version, r.scheme, r.mode, r.emperorId, r.guardId,
          r.outcome, r.adjustmentReason, r.createdAt, r.updatedAt, r.ruleVersion ?? 1],
      );
      for (const [i, id] of r.playerIds.entries()) await client.query(
        `insert into public.round_players
         (round_id, player_id, seat_index, finish_rank, player_name_snapshot, auto_score, final_score)
         values($1,$2,$3,$4,$5,$6,$7)`,
        [r.id, id, i + 1, r.order.indexOf(id) + 1, r.playerNames[id], r.autoScores[id], r.finalScores[id]],
      );
    } else if (r.revokedAt && !old.revokedAt) {
      await client.query(
        "update public.rounds set revoked_at=$2, revoke_reason=$3, row_version=row_version+1 where id=$1",
        [r.id, r.revokedAt, r.revokeReason],
      );
    } else if (!equal(old, r)) {
      if (r.revisions.length !== old.revisions.length + 1) throw new Error("Historical edit is missing its revision");
      const revision = r.revisions.at(-1)!;
      const versionResult = await client.query("select row_version from public.rounds where id=$1", [r.id]);
      const previousVersion = Number(versionResult.rows[0].row_version);
      await client.query(
        `insert into public.round_revisions
         (round_id, previous_version, edited_at, reason, previous_rule_version, previous_data)
         values($1,$2,$3,$4,$6,$5)`,
        [r.id, previousVersion, revision.at, revision.reason, revision.previous, revision.previous.ruleVersion ?? 1],
      );
      await client.query(
        `update public.rounds set emperor_id=$2, guard_id=$3, outcome=$4,
         adjustment_reason=$5, updated_at=$6, row_version=row_version+1 where id=$1`,
        [r.id, r.emperorId, r.guardId, r.outcome, r.adjustmentReason, r.updatedAt],
      );
      for (const id of r.playerIds) await client.query(
        `update public.round_players set finish_rank=$3, auto_score=$4,
         final_score=$5, round_version=round_version+1 where round_id=$1 and player_id=$2`,
        [r.id, id, r.order.indexOf(id) + 1, r.autoScores[id], r.finalScores[id]],
      );
    }
  }
}
