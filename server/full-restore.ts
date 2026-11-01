import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { rawAuthSecret } from "./config";
import { loadFullBackup } from "./full-backup";
import type { DbClient } from "./postgres/pool";
import type { Session } from "./auth";
import { ApiError } from "./errors";
import { lockRevision } from "./postgres/commands";
import { FULL_BACKUP_TABLES, loadRawBackup, type FullBackupTable, type RawBackup } from "./full-backup-tables";
import { fullBackupCounts, type FullBackup, type FullRestorePreview } from "../src/modules/data-management/full-backup";
import { parseBackup, same, isUuid } from "../src/modules/data-management/backup";
import { makeGoujiBackup, parseGoujiBackup } from "../src/games/gouji/backup";
import { validateLineup, validateRules as validateGuandanRules, replay as replayGuandan } from "../src/games/guandan/core";
import { validatePlayers, validateRules as validateDoudizhuRules, validateInput as validateDoudizhuInput, replay as replayDoudizhu, settle as settleDoudizhu } from "../src/games/doudizhu/core";

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ROWS = 200000;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sessionHash = (session: Session) => createHash("sha256").update(session.token).digest("hex");
const fail = (message: string): never => { throw new ApiError(400, message, "INVALID_FULL_BACKUP"); };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys: Record<FullBackupTable, string[]> = {
  players: ["id"], scheme_versions: ["scheme_id", "version"], gouji_scheme_versions: ["scheme_id", "version"],
  rooms: ["id"], room_membership_versions: ["room_id", "version"], room_config_versions: ["room_id", "version"],
  rounds: ["id"], round_players: ["round_id", "player_id"], round_revisions: ["round_id", "previous_version"],
  gouji_room_lineups: ["room_id", "version"], gouji_lineup_players: ["room_id", "version", "player_id"],
  gouji_room_configs: ["room_id"], gouji_groups: ["id"], gouji_group_revisions: ["group_id", "previous_version"],
  gouji_rounds: ["id"], gouji_round_players: ["round_id", "player_id"],
  gouji_round_revisions: ["round_id", "previous_version"], gouji_group_players: ["group_id", "player_id"],
  guandan_room_configs: ["room_id"], guandan_rule_versions: ["room_id", "version"], guandan_entries: ["id"],
  doudizhu_room_configs: ["room_id"], doudizhu_memberships: ["room_id", "version"],
  doudizhu_rule_versions: ["room_id", "version"], doudizhu_rounds: ["id"],
};
const identity = (table: FullBackupTable, row: Record<string, unknown>) => keys[table].map(k => String(row[k])).join(":");
const normal = (v: unknown) => JSON.parse(JSON.stringify(v));
const equivalent = (a: unknown, b: unknown) => same(normal(a), normal(b));
function assertRawMatchesGameData(b: FullBackup) {
  const rooms = new Map(b.raw.rooms.map(r => [String(r.id), r]));
  const players = new Map(b.raw.players.map(p => [String(p.id), p]));
  const allRooms = [
    ...b.data.baohuang.data.rooms.map(r => ({ id: r.id, name: r.name, status: r.status, game: "baohuang" })),
    ...b.data.gouji.rooms.map(r => ({ id: r.id, name: r.name, status: r.status, game: "gouji" })),
    ...b.data.guandan.rooms.map(r => ({ id: r.id, name: r.name, status: r.status, game: "guandan" })),
    ...b.data.doudizhu.rooms.map(r => ({ id: r.id, name: r.name, status: r.status, game: "doudizhu" })),
  ];
  for (const room of allRooms) {
    const raw = rooms.get(room.id);
    if (!raw || raw.name !== room.name || raw.status !== room.status || raw.game_type !== room.game)
      fail(`房间 ${room.id} 的原始记录与游戏数据不一致`);
  }
  for (const player of b.data.baohuang.data.players) {
    const raw = players.get(player.id);
    if (!raw || raw.name !== player.name || raw.active !== player.active) fail(`玩家 ${player.id} 的原始记录不一致`);
  }
  const goujiRounds = new Map(b.data.gouji.rounds.map(r => [r.id, r]));
  const goujiSchemes = new Map(b.data.gouji.schemes.map(s => [`${s.id}:${s.version}`, s]));
  for (const row of b.raw.gouji_scheme_versions)
    if (!equivalent(row.snapshot, goujiSchemes.get(`${row.scheme_id}:${row.version}`)))
      fail(`够级方案 ${row.scheme_id}:${row.version} 的快照不一致`);
  for (const group of b.data.gouji.groups) {
    const raw = b.raw.gouji_groups.find(r => r.id === group.id);
    if (!raw || raw.room_id !== group.roomId || !equivalent(raw.scheme_snapshot, group.scheme) ||
      Number(raw.score_a) !== group.result.federationScores.a ||
      Number(raw.score_b) !== group.result.federationScores.b)
      fail(`够级组 ${group.id} 的积分或方案不一致`);
    const stored = b.raw.gouji_group_players.filter(r => r.group_id === group.id)
      .map(r => ({ playerId: r.player_id, federation: r.federation, outcome: r.outcome }));
    if (!equivalent(stored.sort((a, c) => String(a.playerId).localeCompare(String(c.playerId))),
      [...group.result.players].sort((a, c) => a.playerId.localeCompare(c.playerId))))
      fail(`够级组 ${group.id} 的队伍成绩不一致`);
  }
  for (const raw of b.raw.gouji_rounds) {
    const round = goujiRounds.get(String(raw.id));
    if (!round || round.groupId !== raw.group_id || !equivalent(round.input, raw.input) ||
      !equivalent(round.result, raw.result) || !!round.revokedAt !== !!raw.revoked_at ||
      !!round.excludedAt !== !!raw.excluded_at) fail(`够级对局 ${raw.id} 的原始记录不一致`);
  }
  for (const row of b.raw.gouji_round_players) {
    const round = goujiRounds.get(String(row.round_id));
    if (!round || Number(row.score) !== round.result.playerScores[String(row.player_id)])
      fail(`够级玩家 ${row.player_id} 的对局积分不一致`);
  }
  for (const room of b.data.guandan.rooms) {
    const config = b.raw.guandan_room_configs.find(r => r.room_id === room.id);
    if (!config || !equivalent(config.lineup, room.lineup) || !equivalent(config.initial_levels, room.initialLevels) ||
      !equivalent(config.rules, room.rules) || config.finished_manually !== room.finishedManually)
      fail(`掼蛋房间 ${room.id} 的规则配置不一致`);
    const versions = b.raw.guandan_rule_versions.filter(r => r.room_id === room.id)
      .sort((a, c) => Number(a.version) - Number(c.version)).map(r => r.snapshot);
    if (!equivalent(versions, room.ruleVersions)) fail(`掼蛋房间 ${room.id} 的规则历史不一致`);
    const entries = b.raw.guandan_entries.filter(r => r.room_id === room.id);
    if (entries.length !== room.entries.length) fail(`掼蛋房间 ${room.id} 的历史数量不一致`);
    for (const raw of entries) {
      const entry = room.entries.find(e => e.id === raw.id);
      if (!entry) throw new ApiError(400, `掼蛋记录 ${raw.id} 缺失`, "INVALID_FULL_BACKUP");
      if (entry.kind !== raw.kind || !!entry.revoked !== !!raw.revoked_at) fail(`掼蛋记录 ${raw.id} 不一致`);
      if (entry.kind === "hand" && (!equivalent(entry.input, raw.input) || !equivalent(entry.rules, raw.rules_snapshot)))
        fail(`掼蛋牌局 ${raw.id} 的规则快照不一致`);
      if (entry.kind === "correction" && !equivalent({ team: entry.team, level: entry.level }, raw.input))
        fail(`掼蛋等级修正 ${raw.id} 不一致`);
    }
  }
  for (const room of b.data.doudizhu.rooms) {
    const config = b.raw.doudizhu_room_configs.find(r => r.room_id === room.id);
    if (!config || !equivalent(config.players, room.players) || !equivalent(config.rules, room.rules))
      fail(`斗地主房间 ${room.id} 的规则配置不一致`);
    const versions = b.raw.doudizhu_rule_versions.filter(r => r.room_id === room.id)
      .sort((a, c) => Number(a.version) - Number(c.version)).map(r => r.snapshot);
    if (!equivalent(versions, room.ruleVersions)) fail(`斗地主房间 ${room.id} 的规则历史不一致`);
    const entries = b.raw.doudizhu_rounds.filter(r => r.room_id === room.id);
    if (entries.length !== room.entries.length) fail(`斗地主房间 ${room.id} 的对局数量不一致`);
    for (const raw of entries) {
      const entry = room.entries.find(e => e.id === raw.id);
      if (!entry || !equivalent(entry.input, raw.input) || !equivalent(entry.rules, raw.rules_snapshot) ||
        !equivalent(settleDoudizhu(entry.id, entry.input, entry.rules), raw.result_snapshot) ||
        !!entry.revoked !== !!raw.revoked_at) fail(`斗地主对局 ${raw.id} 的积分或规则快照不一致`);
    }
  }
}

export function parseFullBackup(value: unknown): FullBackup {
  if (!object(value) || value.format !== "tongzhuo-full-backup" || value.formatVersion !== 1)
    fail("文件不是受支持的同桌全量备份");
  let serialized: string;
  try { serialized = JSON.stringify(value); }
  catch { fail("备份 JSON 嵌套过深或无法序列化"); }
  const bytes = Buffer.byteLength(serialized!);
  if (bytes > MAX_BYTES) fail("备份文件超过 64 MiB 限制");
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let visited = 0;
  while (stack.length) {
    const item = stack.pop()!;
    if (++visited > 1000000 || item.depth > 40) fail("备份数据量或嵌套层数超出限制");
    if (object(item.value) || Array.isArray(item.value)) for (const [key, child] of Object.entries(item.value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) fail("备份包含不允许的字段");
      stack.push({ value: child, depth: item.depth + 1 });
    }
  }
  const b = value as unknown as FullBackup;
  if (!Number.isFinite(Date.parse(b.createdAt)) || !Array.isArray(b.schemaVersions) ||
    !b.schemaVersions.every(v => typeof v === "string" && /^\d{14}$/.test(v)) ||
    !object(b.data) || !object(b.raw) || !object(b.counts)) fail("备份头部或数据结构缺失");
  if (!/^[a-f0-9]{64}$/.test(b.sha256) || b.sha256 !== hash({ data: b.data, raw: b.raw }))
    fail("备份完整性校验失败，文件可能已损坏");
  if (Object.keys(b.raw).length !== FULL_BACKUP_TABLES.length) fail("备份缺少必要的数据表或包含未知数据表");
  let total = 0;
  for (const table of FULL_BACKUP_TABLES) {
    const rows = b.raw[table];
    if (!Array.isArray(rows) || (total += rows.length) > MAX_ROWS) fail(`${table} 记录数量无效或超过限制`);
    const seen = new Set<string>();
    for (const [i, row] of rows.entries()) {
      if (!object(row) || keys[table].some(k => row[k] === undefined || row[k] === null)) fail(`${table}[${i}] 主键缺失`);
      const id = identity(table, row);
      if (seen.has(id)) fail(`${table} 中有重复主键 ${id}`);
      seen.add(id);
    }
  }
  try {
    parseBackup(b.data.baohuang, false);
    parseGoujiBackup(makeGoujiBackup(b.data.gouji));
    if (!Array.isArray(b.data.guandan?.rooms) || !Array.isArray(b.data.doudizhu?.rooms))
      fail("掼蛋或斗地主房间数据缺失");
    for (const room of b.data.guandan.rooms) {
      validateLineup(room.lineup); validateGuandanRules(room.rules);
      for (const rules of room.ruleVersions) validateGuandanRules(rules);
      if (!same(replayGuandan(room.lineup, room.initialLevels, room.entries, room.rules, room.finishedManually), room.result))
        fail(`掼蛋房间 ${room.id} 的历史结果不一致`);
    }
    for (const room of b.data.doudizhu.rooms) {
      validatePlayers(room.players); validateDoudizhuRules(room.rules);
      for (const rules of room.ruleVersions) validateDoudizhuRules(rules);
      for (const entry of room.entries) validateDoudizhuInput(entry.input, entry.rules);
      if (!same(replayDoudizhu(room.entries), room.result))
        fail(`斗地主房间 ${room.id} 的历史积分不一致`);
    }
  } catch (e) { fail(`游戏数据校验失败：${(e as Error).message}`); }
  if (!same(fullBackupCounts(b.data), b.counts) || b.raw.rooms.length !== b.counts.rooms ||
    b.raw.players.length !== b.counts.players ||
    b.raw.rounds.length + b.raw.gouji_rounds.length + b.raw.guandan_entries.length + b.raw.doudizhu_rounds.length !== b.counts.rounds)
    fail("备份汇总数量与原始数据不一致");
  for (const room of b.raw.rooms) {
    if (!isUuid(room.id) || !["baohuang", "gouji", "guandan", "doudizhu"].includes(String(room.game_type)))
      fail("房间 ID 或游戏类型无效");
  }
  assertRawMatchesGameData(b);
  return b;
}

function compare(source: RawBackup, before: RawBackup, mode: "merge" | "overwrite") {
  const currentRooms = new Map(before.rooms.map(r => [String(r.id), r]));
  const duplicateRooms = source.rooms.filter(r => currentRooms.has(String(r.id))).length;
  const conflicts: string[] = [];
  for (const room of source.rooms) {
    const prior = currentRooms.get(String(room.id));
    if (prior && (prior.game_type !== room.game_type || normal(prior.created_at) !== normal(room.created_at)))
      conflicts.push(`房间 ID ${room.id} 已属于另一条记录`);
  }
  const sourcePlayers = new Map(before.players.map(r => [String(r.id), r]));
  for (const player of source.players) {
    const prior = sourcePlayers.get(String(player.id));
    if (prior && normal(prior.created_at) !== normal(player.created_at)) conflicts.push(`玩家 ID ${player.id} 已属于另一人`);
  }
  let newRounds = 0, skippedRows = 0;
  const sourceGroups = new Map(source.gouji_groups.map(g => [String(g.id), g]));
  const beforeGroups = new Map(before.gouji_groups.map(g => [String(g.id), g]));
  const newGoujiGroupIds = new Set(source.gouji_rounds.filter(r =>
    !before.gouji_rounds.some(existing => existing.id === r.id)).map(r => String(r.group_id)));
  if (mode === "merge") for (const id of newGoujiGroupIds) {
    const prior = beforeGroups.get(id), next = sourceGroups.get(id);
    if (!prior || !next) continue;
    const sourceIds = new Set(source.gouji_rounds.filter(r => r.group_id === id).map(r => String(r.id)));
    if (before.gouji_rounds.some(r => r.group_id === id && !sourceIds.has(String(r.id))) ||
      prior.scheme_id !== next.scheme_id || prior.scheme_version !== next.scheme_version ||
      prior.regular_count !== next.regular_count || prior.deleted_at)
      conflicts.push(`够级组 ${id} 有分叉历史或配置冲突`);
  }
  for (const table of FULL_BACKUP_TABLES) {
    const known = new Map(before[table].map(r => [identity(table, r), r]));
    for (const row of source[table]) {
      const prior = known.get(identity(table, row));
      if (!prior) { if (["rounds", "gouji_rounds", "guandan_entries", "doudizhu_rounds"].includes(table)) newRounds++; }
      else {
        skippedRows++;
        if (table !== "rooms" && table !== "players" && !table.endsWith("_configs") &&
          table !== "gouji_group_players" && !(table === "gouji_groups" && newGoujiGroupIds.has(String(row.id))) &&
          !same(normal(prior), normal(row))) {
          // A merge never silently changes a historical item with the same stable ID.
          if (mode === "merge") conflicts.push(`${table} ${identity(table, row)} 与现有历史冲突`);
        }
      }
    }
  }
  return { duplicateRooms, newRooms: source.rooms.length - duplicateRooms,
    replaceRooms: mode === "overwrite" ? duplicateRooms : 0,
    removeRooms: mode === "overwrite" ? before.rooms.length - duplicateRooms : 0, newRounds, skippedRows,
    conflicts: conflicts.slice(0, 30) };
}
export async function previewFullRestore(client: DbClient, raw: unknown, mode: "merge" | "overwrite"): Promise<FullRestorePreview> {
  const backup = parseFullBackup(raw);
  const before = await loadRawBackup(client);
  const state = await client.query("select revision from public.scorekeeper_state where id=true");
  const migrations = await client.query("select version from supabase_migrations.schema_migrations");
  const installed = new Set(migrations.rows.map(r => String(r.version)));
  for (const version of backup.schemaVersions) if (!installed.has(version)) fail(`数据库缺少备份所需迁移 ${version}`);
  const columns = await client.query("select table_name,column_name from information_schema.columns where table_schema='public'");
  const allowed = new Map<string, Set<string>>();
  for (const col of columns.rows) {
    if (!allowed.has(col.table_name)) allowed.set(col.table_name, new Set());
    allowed.get(col.table_name)!.add(col.column_name);
  }
  for (const table of FULL_BACKUP_TABLES) for (const row of backup.raw[table])
    for (const key of Object.keys(row)) if (!allowed.get(table)?.has(key)) fail(`${table}.${key} 不属于当前数据库结构`);
  return { counts: backup.counts, createdAt: backup.createdAt, mode, revision: Number(state.rows[0].revision),
    beforeHash: hash(before), ...compare(backup.raw, before, mode) };
}

function signature(payload: string) {
  const secret = rawAuthSecret();
  if (!secret) throw new Error("AUTH_SECRET is missing");
  return createHmac("sha256", secret).update(`full-restore-v1:${payload}`).digest("hex");
}
export function prepareFullRestore(preview: FullRestorePreview, backup: FullBackup, session: Session) {
  if (preview.conflicts.length) throw new ApiError(400, preview.conflicts[0], "RESTORE_CONFLICT");
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const payload = Buffer.from(JSON.stringify({ preview, sourceHash: backup.sha256,
    sessionHash: sessionHash(session), expiresAt })).toString("base64url");
  return { preview, token: `${payload}.${signature(payload)}`, expiresAt };
}
function verify(token: unknown, session: Session): { preview: FullRestorePreview; sourceHash: string } {
  if (typeof token !== "string" || token.length > 8192) fail("恢复确认凭据无效");
  const [payload, mac] = (token as string).split(".");
  if (!payload || !mac || !/^[a-f0-9]{64}$/.test(mac) ||
    !timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(signature(payload), "hex"))) fail("恢复确认凭据无效");
  let value: { preview: FullRestorePreview; sourceHash: string; sessionHash: string; expiresAt: string };
  try { value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); }
  catch { fail("恢复确认凭据无效"); }
  if (value!.sessionHash !== sessionHash(session) || Date.parse(value!.expiresAt) <= Date.now())
    fail("恢复确认已过期或登录会话不符，请重新预览");
  return value!;
}

async function insertMissing(client: DbClient, source: RawBackup, before: RawBackup) {
  const inserted: Record<string, number> = {};
  // The active room FK is deferred; every other parent precedes its children.
  await client.query("set constraints all deferred");
  for (const table of FULL_BACKUP_TABLES) {
    const known = new Set(before[table].map(r => identity(table, r)));
    for (const row of source[table]) {
      if (known.has(identity(table, row))) continue;
      const columns = Object.keys(row);
      if (!columns.length || columns.some(c => !/^[a-z][a-z0-9_]*$/.test(c))) fail(`${table} 包含无效列名`);
      const placeholders = columns.map((_, i) => `$${i + 1}`).join(",");
      await client.query(`insert into public.${table}(${columns.join(",")}) values(${placeholders})`,
        columns.map(c => typeof row[c] === "object" && row[c] !== null ? JSON.stringify(row[c]) : row[c]));
      inserted[table] = (inserted[table] ?? 0) + 1;
    }
  }
  return inserted;
}

async function syncGoujiGroups(client: DbClient, source: RawBackup, before: RawBackup) {
  const priorRoundIds = new Set(before.gouji_rounds.map(r => String(r.id)));
  const touched = new Set(source.gouji_rounds.filter(r => !priorRoundIds.has(String(r.id))).map(r => String(r.group_id)));
  const priorGroups = new Set(before.gouji_groups.map(g => String(g.id)));
  for (const id of touched) {
    if (!priorGroups.has(id)) continue;
    const group = source.gouji_groups.find(g => g.id === id);
    if (!group) throw new ApiError(400, `够级组 ${id} 缺失`, "INVALID_FULL_BACKUP");
    await client.query(`update public.gouji_groups set status=$2,outcome=$3,score_a=$4,score_b=$5,updated_at=$6 where id=$1`,
      [id, group.status, group.outcome, group.score_a, group.score_b, group.updated_at]);
    await client.query("delete from public.gouji_group_players where group_id=$1", [id]);
    for (const player of source.gouji_group_players.filter(p => p.group_id === id))
      await client.query("insert into public.gouji_group_players(group_id,player_id,federation,outcome) values($1,$2,$3,$4)",
        [id, player.player_id, player.federation, player.outcome]);
  }
}

async function applyRestoreGraph(client: DbClient, backup: FullBackup,
  mode: "merge" | "overwrite", session: Session) {
  const before = await loadRawBackup(client);
  if (mode === "overwrite") {
    for (const room of before.rooms)
      await client.query("select public.full_restore_delete_room($1,$2)", [room.id, sessionHash(session)]);
    await client.query("select public.full_restore_reset_players($1)", [sessionHash(session)]);
  }
  const afterDeletes = mode === "overwrite" ? await loadRawBackup(client) : before;
  const inserted = await insertMissing(client, backup.raw, afterDeletes);
  if (mode === "merge") await syncGoujiGroups(client, backup.raw, before);
  // Every restored room must be readable by its existing game loader.
  const restored = await loadFullBackup(client);
  const restoredIds = new Set(restored.raw.rooms.map(r => String(r.id)));
  for (const room of backup.raw.rooms) if (!restoredIds.has(String(room.id)))
    throw new Error(`Room ${room.id} missing after restore`);
  return inserted;
}

// Savepoint makes the final preview prove that the entire graph satisfies SQL
// constraints and all game readers without changing cloud data.
export async function validateFullRestorePlan(client: DbClient, backup: FullBackup,
  mode: "merge" | "overwrite", session: Session) {
  await client.query("savepoint full_restore_check");
  let failure: unknown;
  try { await applyRestoreGraph(client, backup, mode, session); }
  catch (error) { failure = error; }
  finally {
    await client.query("rollback to savepoint full_restore_check");
    await client.query("release savepoint full_restore_check");
  }
  if (failure) throw new ApiError(400, `备份数据无法完整恢复：${(failure as Error).message}`, "RESTORE_VALIDATION_FAILED");
}

export async function commitFullRestore(client: DbClient, raw: unknown, mode: "merge" | "overwrite",
  token: unknown, requestId: string, session: Session) {
  if (!isUuid(requestId)) fail("恢复请求 ID 无效");
  const backup = parseFullBackup(raw), signed = verify(token, session);
  if (signed.sourceHash !== backup.sha256 || signed.preview.mode !== mode) fail("备份文件或恢复模式已改变");
  const requestHash = hash({ sourceHash: backup.sha256, mode, token });
  const locked = await lockRevision(client);
  const old = await client.query("select * from public.full_restore_batches where request_id=$1", [requestId]);
  if (old.rows.length) {
    if (old.rows[0].request_hash !== requestHash || old.rows[0].session_hash !== sessionHash(session))
      throw new ApiError(409, "请求 ID 已用于其他恢复", "REQUEST_ID_REUSED");
    return { ...old.rows[0].result_data, replayed: true };
  }
  const current = await previewFullRestore(client, backup, mode);
  if (current.revision !== signed.preview.revision || current.revision !== Number(locked.rows[0].revision) ||
    current.beforeHash !== signed.preview.beforeHash || current.conflicts.length)
    throw new ApiError(409, "云端数据已改变或出现冲突，请重新预览", "STALE_RESTORE");
  const inserted = await applyRestoreGraph(client, backup, mode, session);
  const result = { requestId, mode, committedAt: new Date().toISOString(),
    roomsAdded: current.newRooms, roomsReplaced: current.replaceRooms, roomsRemoved: current.removeRooms,
    roundsAdded: current.newRounds, inserted, revision: current.revision + 1 };
  await client.query("insert into public.full_restore_batches(request_id,request_hash,session_hash,result_data) values($1,$2,$3,$4)",
    [requestId, requestHash, sessionHash(session), result]);
  await client.query("update public.scorekeeper_state set revision=revision+1,updated_at=now() where id=true");
  return result;
}
