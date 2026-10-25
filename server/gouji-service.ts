import { randomUUID } from "node:crypto";
import { calculateRound, settleGroup, validateScheme } from "../src/games/gouji/core/rules";
import { DEFAULT_GOUJI_SCHEME_ID } from "../src/games/gouji/core/constants";
import type { Federation, GroupRound, Participant, RoundInput, Scheme } from "../src/games/gouji/core/types";
import type { GoujiData, GoujiGroup, GoujiRound } from "../src/games/gouji/model";
import { parseGoujiBackup } from "../src/games/gouji/backup";
import { same } from "../src/shared/validation";
import type { Command } from "../src/contracts/api";
import type { DbClient } from "./postgres/pool";
import { ApiError } from "./errors";

export { DEFAULT_GOUJI_SCHEME_ID } from "../src/games/gouji/core/constants";
const iso = (value: Date | string): string => new Date(value).toISOString();
const bad = (message: string): never => { throw new ApiError(400, message); };
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) bad("够级请求格式无效");
  return value as Record<string, unknown>;
};
const uuid = (value: unknown): string => {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
    bad("玩家或记录 ID 无效");
  return value as string;
};
const reason = (value: unknown): string => {
  if (typeof value !== "string" || !value.trim() || value.length > 1000) bad("请填写修改或删除原因");
  return (value as string).trim();
};
const name = (value: unknown): string => {
  if (typeof value !== "string" || !value.trim() || value.length > 100) bad("请填写有效名称");
  return (value as string).trim();
};
const count = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 5) bad("每组常规局数必须为1至5局");
  return value as number;
};
const participants = (value: unknown): RoundInput["participants"] => {
  if (!Array.isArray(value) || value.length !== 6) bad("每局必须恰好六名玩家");
  const list = (value as unknown[]).map(raw => {
    const p = record(raw);
    if (p.federation !== "a" && p.federation !== "b") bad("联邦归属无效");
    return { playerId: uuid(p.playerId), federation: p.federation as Federation };
  });
  if (new Set(list.map(p => p.playerId)).size !== 6 || list.filter(p => p.federation === "a").length !== 3)
    bad("两个联邦必须各有三名不同玩家");
  return list as RoundInput["participants"];
};
const parseInput = (raw: unknown): RoundInput => {
  const value = record(raw);
  const lineup = participants(value.participants);
  if (!Array.isArray(value.order) || value.order.length !== 6) bad("请填写完整走科顺序");
  const order = (value.order as unknown[]).map(uuid) as RoundInput["order"];
  const openings = record(value.openings ?? {});
  if (Object.values(openings).some(v => v !== "open" && v !== "unopened" && v !== undefined)) bad("开点记录无效");
  if (!Array.isArray(value.events) || value.events.length > 100) bad("特殊事件数量无效");
  const events = (value.events as unknown[]).map(item => record(item)) as unknown as RoundInput["events"];
  for (const event of events) {
    uuid(event.playerId);
    if (event.type === "burn") {
      if (!Number.isSafeInteger(event.counterLevel) || event.counterLevel < 0 || event.counterLevel > 100) bad("反烧级数无效");
      if (event.targetId !== undefined) uuid(event.targetId);
    } else if (event.type === "muff") {
      if (event.targetId !== undefined) uuid(event.targetId);
    } else if (event.type === "adjustment") {
      if (typeof event.points !== "number" || typeof event.reason !== "string") bad("其他计分调整无效");
    } else if (event.type !== "muffled" && event.type !== "unburn") bad("特殊事件类型无效");
  }
  let opponentResults: RoundInput["opponentResults"];
  if (value.opponentResults !== undefined) {
    if (!Array.isArray(value.opponentResults) || value.opponentResults.length !== 3) bad("对头结果无效");
    opponentResults = (value.opponentResults as unknown[]).map(raw => {
      const pair = record(raw);
      if (pair.outcome !== "a" && pair.outcome !== "b" && pair.outcome !== "draw") bad("对头胜负结果无效");
      return { aId: uuid(pair.aId), bId: uuid(pair.bId), outcome: pair.outcome as "a" | "b" | "draw" };
    });
  }
  return { participants: lineup, order, openings: openings as RoundInput["openings"], events,
    ...(opponentResults ? { opponentResults } : {}) };
};

async function ensurePlayers(client: DbClient, lineup: Participant[], active: boolean): Promise<Record<string, string>> {
  const ids = lineup.map(p => p.playerId);
  const rows = await client.query("select id,name,active from public.players where id = any($1::uuid[])", [ids]);
  if (rows.rows.length !== 6 || (active && rows.rows.some(p => !p.active))) bad("请选择六名可用玩家");
  return Object.fromEntries(rows.rows.map(p => [p.id, p.name]));
}
async function getScheme(client: DbClient, ref: unknown): Promise<Scheme> {
  const value = record(ref);
  const id = uuid(value.id);
  const version = value.version;
  if (!Number.isSafeInteger(version) || (version as number) < 1) bad("积分方案版本无效");
  const rows = await client.query("select snapshot from public.gouji_scheme_versions where scheme_id=$1 and version=$2", [id, version]);
  if (!rows.rowCount) throw new ApiError(404, "够级积分方案不存在");
  const scheme = rows.rows[0].snapshot as Scheme;
  validateScheme(scheme);
  return scheme;
}
async function getRoom(client: DbClient, roomId: string) {
  const rows = await client.query("select * from public.rooms where id=$1 and game_type='gouji'", [roomId]);
  if (!rows.rowCount) throw new ApiError(404, "够级房间不存在");
  return rows.rows[0];
}
async function getGroup(client: DbClient, groupId: string) {
  const rows = await client.query("select * from public.gouji_groups where id=$1", [groupId]);
  if (!rows.rowCount || rows.rows[0].deleted_at) throw new ApiError(404, "够级组不存在");
  return rows.rows[0];
}
async function currentLineup(client: DbClient, roomId: string): Promise<{ version: number; participants: RoundInput["participants"] }> {
  const config = await client.query("select current_lineup_version from public.gouji_room_configs where room_id=$1", [roomId]);
  if (!config.rowCount) throw new ApiError(404, "够级房间配置不存在");
  const version = Number(config.rows[0].current_lineup_version);
  const rows = await client.query(
    "select player_id,federation from public.gouji_lineup_players where room_id=$1 and version=$2 order by seat_index", [roomId, version]);
  return { version, participants: participants(rows.rows.map(p => ({ playerId: p.player_id, federation: p.federation }))) };
}
async function insertLineup(client: DbClient, roomId: string, version: number, groupNumber: number, lineup: RoundInput["participants"]) {
  await client.query("insert into public.gouji_room_lineups(room_id,version,group_number) values($1,$2,$3)", [roomId, version, groupNumber]);
  for (const [index, p] of lineup.entries()) await client.query(
    "insert into public.gouji_lineup_players(room_id,version,player_id,federation,seat_index) values($1,$2,$3,$4,$5)",
    [roomId, version, p.playerId, p.federation, index + 1]);
  await client.query("update public.gouji_room_configs set current_lineup_version=$2 where room_id=$1", [roomId, version]);
}
async function groupRounds(client: DbClient, groupId: string): Promise<GroupRound[]> {
  const rows = await client.query("select id,kind,slot,revoked_at,excluded_at,input,result from public.gouji_rounds where group_id=$1 order by created_at,id", [groupId]);
  return rows.rows.map(r => ({ id: r.id, kind: r.kind, slot: r.slot, revoked: !!r.revoked_at, excluded: !!r.excluded_at,
    input: r.input as RoundInput, result: r.result }));
}
async function syncGroup(client: DbClient, groupId: string): Promise<void> {
  const group = await getGroup(client, groupId);
  const rounds = await groupRounds(client, groupId);
  const result = settleGroup(rounds, group.regular_count, (group.scheme_snapshot as Scheme).tieMode);
  await client.query("update public.gouji_groups set status=$2,outcome=$3,score_a=$4,score_b=$5,updated_at=now() where id=$1",
    [groupId, result.status, result.outcome, result.federationScores.a, result.federationScores.b]);
  await client.query("delete from public.gouji_group_players where group_id=$1", [groupId]);
  for (const player of result.players) await client.query(
    "insert into public.gouji_group_players(group_id,player_id,federation,outcome) values($1,$2,$3,$4)",
    [groupId, player.playerId, player.federation, player.outcome]);
}
async function insertRoundPlayers(client: DbClient, roundId: string, input: RoundInput,
  result: ReturnType<typeof calculateRound>, playerNames: Record<string, string>) {
  for (const p of input.participants) await client.query(
    "insert into public.gouji_round_players(round_id,player_id,player_name_snapshot,federation,finish_rank,score) values($1,$2,$3,$4,$5,$6)",
    [roundId, p.playerId, playerNames[p.playerId], p.federation, input.order.indexOf(p.playerId) + 1, result.playerScores[p.playerId]]);
}

export async function loadGoujiData(client: DbClient): Promise<GoujiData> {
  const [state, playerRows, schemeRows, roomRows, configRows, lineupRows, lineupPlayerRows,
    groupRows, groupRevisionRows, roundRows, roundPlayerRows, revisionRows] = await Promise.all([
    client.query("select revision from public.scorekeeper_state where id=true"),
    client.query("select * from public.players order by created_at,id"),
    client.query("select * from public.gouji_scheme_versions order by created_at,scheme_id,version"),
    client.query("select * from public.rooms where game_type='gouji' order by created_at,id"),
    client.query("select * from public.gouji_room_configs"),
    client.query("select * from public.gouji_room_lineups order by room_id,version"),
    client.query("select * from public.gouji_lineup_players order by room_id,version,seat_index"),
    client.query("select * from public.gouji_groups order by room_id,number"),
    client.query("select * from public.gouji_group_revisions order by group_id,previous_version"),
    client.query("select * from public.gouji_rounds order by created_at,id"),
    client.query("select * from public.gouji_round_players order by round_id,finish_rank"),
    client.query("select * from public.gouji_round_revisions order by round_id,previous_version"),
  ]);
  const schemes = schemeRows.rows.map(s => s.snapshot as Scheme);
  const rooms = roomRows.rows.map(r => {
    const config = configRows.rows.find(c => c.room_id === r.id);
    const scheme = schemes.find(s => s.id === config.scheme_id && s.version === config.scheme_version);
    if (!scheme) throw new Error("Gouji room scheme is missing");
    return { id: r.id, name: r.name, status: r.status, createdAt: iso(r.created_at),
      ...(r.ended_at ? { endedAt: iso(r.ended_at) } : {}), scheme, regularCount: config.regular_count,
      lineups: lineupRows.rows.filter(l => l.room_id === r.id).map(l => ({
        version: l.version, groupNumber: l.group_number, changedAt: iso(l.changed_at),
        participants: participants(lineupPlayerRows.rows.filter(p => p.room_id === r.id && p.version === l.version)
          .map(p => ({ playerId: p.player_id, federation: p.federation }))),
      })),
    };
  });
  const rounds: GoujiRound[] = roundRows.rows.map(r => ({
    id: r.id, groupId: r.group_id, kind: r.kind, slot: r.slot, lineupVersion: r.lineup_version,
    input: r.input, result: r.result,
    playerNames: Object.fromEntries(roundPlayerRows.rows.filter(p => p.round_id === r.id)
      .map(p => [p.player_id, p.player_name_snapshot])),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    ...(r.revoked_at ? { revokedAt: iso(r.revoked_at), revokeReason: r.revoke_reason } : {}),
    ...(r.excluded_at ? { excludedAt: iso(r.excluded_at), excludeReason: r.exclude_reason } : {}),
    rowVersion: r.row_version,
    revisions: revisionRows.rows.filter(h => h.round_id === r.id).map(h => ({
      at: iso(h.edited_at), reason: h.reason, previous: h.previous_data,
    })),
  }));
  const groups: GoujiGroup[] = groupRows.rows.map(g => ({
    id: g.id, roomId: g.room_id, number: g.number, regularCount: g.regular_count,
    scheme: g.scheme_snapshot, createdAt: iso(g.created_at), updatedAt: iso(g.updated_at),
    ...(g.deleted_at ? { deletedAt: iso(g.deleted_at), deleteReason: g.delete_reason } : {}),
    revisions: groupRevisionRows.rows.filter(h => h.group_id === g.id).map(h => ({
      at: iso(h.edited_at), reason: h.reason, previousRegularCount: h.previous_data.regularCount,
    })),
    result: settleGroup(rounds.filter(r => r.groupId === g.id).map(r => ({
      id: r.id, kind: r.kind, slot: r.slot, revoked: !!r.revokedAt, excluded: !!r.excludedAt,
      input: r.input, result: r.result,
    })), g.regular_count, (g.scheme_snapshot as Scheme).tieMode),
  }));
  return { revision: Number(state.rows[0].revision),
    players: playerRows.rows.map(p => ({ id: p.id, name: p.name, active: p.active, createdAt: iso(p.created_at) })),
    schemes, rooms, groups, rounds };
}

export async function applyGoujiCommand(client: DbClient, command: Command): Promise<{ entityId?: string }> {
  const p = record(command.payload);
  switch (command.action) {
    case "gouji.backup.import": {
      let backup: ReturnType<typeof parseGoujiBackup>;
      try { backup = parseGoujiBackup(p.backup); }
      catch { bad("够级备份校验失败，未导入任何数据"); }
      const existing = await client.query("select count(*) as count from public.rooms where game_type='gouji'");
      if (Number(existing.rows[0].count) > 0) bad("为保护现有够级记录，仅支持导入到没有够级房间的数据库");
      const data = backup!.data;
      for (const player of data.players) {
        const row = await client.query("select created_at from public.players where id=$1", [player.id]);
        if (row.rowCount) {
          if (iso(row.rows[0].created_at) !== player.createdAt) bad("玩家 ID 与现有档案冲突");
        } else await client.query("insert into public.players(id,name,active,created_at) values($1,$2,$3,$4)",
          [player.id, player.name, player.active, player.createdAt]);
      }
      for (const scheme of data.schemes) {
        const row = await client.query("select snapshot from public.gouji_scheme_versions where scheme_id=$1 and version=$2",
          [scheme.id, scheme.version]);
        if (row.rowCount) {
          if (!same(row.rows[0].snapshot, scheme)) bad("方案版本与现有数据冲突");
        } else await client.query("insert into public.gouji_scheme_versions(scheme_id,version,name,snapshot,created_at) values($1,$2,$3,$4,$5)",
          [scheme.id, scheme.version, scheme.name, scheme, scheme.createdAt]);
      }
      for (const room of data.rooms) {
        const maxLineupVersion = Math.max(...room.lineups.map(l => l.version));
        await client.query("insert into public.rooms(id,name,game_type,status,created_at,ended_at,current_membership_version,current_config_version) values($1,$2,'gouji',$3,$4,$5,null,null)",
          [room.id, room.name, room.status, room.createdAt, room.endedAt ?? null]);
        await client.query("insert into public.gouji_room_configs(room_id,current_lineup_version,scheme_id,scheme_version,regular_count) values($1,$2,$3,$4,$5)",
          [room.id, maxLineupVersion, room.scheme.id, room.scheme.version, room.regularCount]);
        for (const lineup of room.lineups) {
          await client.query("insert into public.gouji_room_lineups(room_id,version,group_number,changed_at) values($1,$2,$3,$4)",
            [room.id, lineup.version, lineup.groupNumber, lineup.changedAt]);
          for (const [i, player] of lineup.participants.entries()) await client.query(
            "insert into public.gouji_lineup_players(room_id,version,player_id,federation,seat_index) values($1,$2,$3,$4,$5)",
            [room.id, lineup.version, player.playerId, player.federation, i + 1]);
        }
      }
      for (const group of data.groups) {
        await client.query(`insert into public.gouji_groups(id,room_id,number,regular_count,scheme_id,scheme_version,
          scheme_snapshot,status,outcome,score_a,score_b,created_at,updated_at,config_version,deleted_at,delete_reason)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [group.id, group.roomId, group.number, group.regularCount, group.scheme.id, group.scheme.version,
          group.scheme, group.result.status, group.result.outcome,
          group.result.federationScores.a, group.result.federationScores.b,
          group.createdAt, group.updatedAt, group.revisions.length, group.deletedAt ?? null, group.deleteReason ?? null]);
        for (const [i, revision] of group.revisions.entries()) await client.query(
          "insert into public.gouji_group_revisions(group_id,previous_version,edited_at,reason,previous_data) values($1,$2,$3,$4,$5)",
          [group.id, i, revision.at, revision.reason, { regularCount: revision.previousRegularCount }]);
      }
      for (const round of data.rounds) {
        await client.query(`insert into public.gouji_rounds(id,group_id,kind,slot,lineup_version,input,result,
          created_at,updated_at,revoked_at,revoke_reason,excluded_at,exclude_reason,row_version)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [round.id, round.groupId, round.kind, round.slot, round.lineupVersion, round.input, round.result,
          round.createdAt, round.updatedAt, round.revokedAt ?? null, round.revokeReason ?? null,
          round.excludedAt ?? null, round.excludeReason ?? null, round.rowVersion]);
        await insertRoundPlayers(client, round.id, round.input, round.result, round.playerNames);
        for (const [i, revision] of round.revisions.entries()) await client.query(
          "insert into public.gouji_round_revisions(round_id,previous_version,edited_at,reason,previous_data) values($1,$2,$3,$4,$5)",
          [round.id, i, revision.at, revision.reason, revision.previous]);
      }
      for (const group of data.groups.filter(g => !g.deletedAt)) for (const player of group.result.players) await client.query(
        "insert into public.gouji_group_players(group_id,player_id,federation,outcome) values($1,$2,$3,$4)",
        [group.id, player.playerId, player.federation, player.outcome]);
      return {};
    }
    case "gouji.scheme.add": {
      const source = record(p.scheme);
      const id = source.id === undefined ? randomUUID() : uuid(source.id);
      if (id === DEFAULT_GOUJI_SCHEME_ID) bad("默认方案不可修改，请先复制");
      const previous = await client.query("select coalesce(max(version),0) as version from public.gouji_scheme_versions where scheme_id=$1", [id]);
      const version = Number(previous.rows[0].version) + 1;
      if (source.version !== undefined && source.version !== version) throw new ApiError(409, "方案版本已变化，请刷新后重试");
      const scheme = { ...source, id, version, createdAt: new Date().toISOString() } as unknown as Scheme;
      validateScheme(scheme);
      await client.query("insert into public.gouji_scheme_versions(scheme_id,version,name,snapshot,created_at) values($1,$2,$3,$4,$5)",
        [id, version, scheme.name, scheme, scheme.createdAt]);
      return { entityId: id };
    }
    case "gouji.room.create": {
      const lineup = participants(p.participants);
      await ensurePlayers(client, lineup, true);
      const scheme = await getScheme(client, p.scheme);
      const roomId = randomUUID();
      await client.query("insert into public.rooms(id,name,game_type,status,current_membership_version,current_config_version) values($1,$2,'gouji','active',null,null)",
        [roomId, name(p.name)]);
      await client.query("insert into public.gouji_room_configs(room_id,current_lineup_version,scheme_id,scheme_version,regular_count) values($1,1,$2,$3,$4)",
        [roomId, scheme.id, scheme.version, count(p.regularCount ?? 5)]);
      await insertLineup(client, roomId, 1, 1, lineup);
      return { entityId: roomId };
    }
    case "gouji.room.lineup": {
      const roomId = uuid(p.roomId);
      const room = await getRoom(client, roomId);
      if (room.status !== "active") bad("只有进行中的房间可以换人");
      const next = participants(p.participants);
      await ensurePlayers(client, next, true);
      const current = await currentLineup(client, roomId);
      const groups = await client.query("select id,number,status from public.gouji_groups where room_id=$1 and deleted_at is null order by number desc limit 1", [roomId]);
      const last = groups.rows[0];
      const groupNumber = last?.status === "in-progress" ? last.number : (last?.number ?? 0) + 1;
      if (last?.status === "in-progress") {
        const played = await groupRounds(client, last.id);
        const affiliations = new Map<string, Federation>();
        for (const round of played.filter(r => !r.revoked && !r.excluded)) for (const player of round.input.participants)
          affiliations.set(player.playerId, player.federation);
        if (next.some(player => affiliations.has(player.playerId) && affiliations.get(player.playerId) !== player.federation))
          bad("同一组内不能跨联邦换人");
      }
      if (JSON.stringify(current.participants) === JSON.stringify(next)) bad("上场名单没有变化");
      await insertLineup(client, roomId, current.version + 1, groupNumber, next);
      return { entityId: roomId };
    }
    case "gouji.room.config": {
      const roomId = uuid(p.roomId);
      const room = await getRoom(client, roomId);
      if (room.status === "ended") bad("已结束房间不能修改后续配置");
      const scheme = await getScheme(client, p.scheme);
      await client.query("update public.gouji_room_configs set scheme_id=$2,scheme_version=$3,regular_count=$4 where room_id=$1",
        [roomId, scheme.id, scheme.version, count(p.regularCount)]);
      if (p.name !== undefined) await client.query("update public.rooms set name=$2 where id=$1", [roomId, name(p.name)]);
      return { entityId: roomId };
    }
    case "gouji.room.status": {
      const roomId = uuid(p.roomId);
      const room = await getRoom(client, roomId);
      if (room.status === "ended" || !["active", "paused", "ended"].includes(String(p.status))) bad("房间状态无效");
      await client.query("update public.rooms set status=$2,ended_at=case when $2='ended' then now() else null end where id=$1", [roomId, p.status]);
      return { entityId: roomId };
    }
    case "gouji.group.create": {
      const roomId = uuid(p.roomId);
      const room = await getRoom(client, roomId);
      if (room.status !== "active") bad("只有进行中的房间可以开始新组");
      const previous = await client.query("select number,status from public.gouji_groups where room_id=$1 and deleted_at is null order by number desc limit 1", [roomId]);
      if (previous.rows[0]?.status === "in-progress") bad("请先完成当前组");
      const lastNumber = await client.query("select coalesce(max(number),0) as number from public.gouji_groups where room_id=$1", [roomId]);
      const number = Number(lastNumber.rows[0].number) + 1;
      const config = await client.query("select * from public.gouji_room_configs where room_id=$1", [roomId]);
      const c = config.rows[0];
      const scheme = await getScheme(client, { id: c.scheme_id, version: c.scheme_version });
      const current = await currentLineup(client, roomId);
      const lineupHeader = await client.query("select group_number from public.gouji_room_lineups where room_id=$1 and version=$2",
        [roomId, current.version]);
      if (lineupHeader.rows[0].group_number !== number)
        await insertLineup(client, roomId, current.version + 1, number, current.participants);
      const groupId = randomUUID();
      await client.query("insert into public.gouji_groups(id,room_id,number,regular_count,scheme_id,scheme_version,scheme_snapshot,status) values($1,$2,$3,$4,$5,$6,$7,'in-progress')",
        [groupId, roomId, number, c.regular_count, scheme.id, scheme.version, scheme]);
      return { entityId: groupId };
    }
    case "gouji.group.config": {
      const groupId = uuid(p.groupId);
      const group = await getGroup(client, groupId);
      const regularCount = count(p.regularCount);
      if (regularCount === group.regular_count) bad("组局数没有变化");
      const rounds = await groupRounds(client, groupId);
      if (rounds.some(r => !r.revoked && !r.excluded && r.kind === "extra")) bad("已有计分加赛的组不能修改常规局数");
      settleGroup(rounds, regularCount, (group.scheme_snapshot as Scheme).tieMode);
      await client.query("insert into public.gouji_group_revisions(group_id,previous_version,reason,previous_data) values($1,$2,$3,$4)",
        [groupId, group.config_version, reason(p.reason), { regularCount: group.regular_count }]);
      await client.query("update public.gouji_groups set regular_count=$2,config_version=config_version+1,updated_at=now() where id=$1",
        [groupId, regularCount]);
      await syncGroup(client, groupId);
      return { entityId: groupId };
    }
    case "gouji.round.save": {
      const groupId = uuid(p.groupId);
      const group = await getGroup(client, groupId);
      const room = await getRoom(client, group.room_id);
      const input = parseInput(p.input);
      const scheme = group.scheme_snapshot as Scheme;
      const result = calculateRound(input, scheme);
      const existingId = p.roundId === undefined ? undefined : uuid(p.roundId);
      const oldRows = existingId ? await client.query("select * from public.gouji_rounds where id=$1 and group_id=$2", [existingId, groupId]) : undefined;
      const old = oldRows?.rows[0];
      if (existingId && (!old || old.revoked_at || old.excluded_at)) bad("已撤销、仅留历史或不存在的局不能修改");
      if (!existingId && room.status !== "active") bad("只有进行中的房间可以新增局");
      if (!existingId && group.status === "settled") bad("已结算组不能继续新增局");
      const kind = old?.kind ?? p.kind;
      const slot = old?.slot ?? p.slot;
      if ((kind !== "regular" && kind !== "extra") || !Number.isSafeInteger(slot) || slot < 1 ||
          (kind === "regular" && slot > group.regular_count)) bad("局数或局类型无效");
      const lineup = await currentLineup(client, group.room_id);
      if (!existingId && JSON.stringify(input.participants) !== JSON.stringify(lineup.participants))
        bad("本局参赛者必须与当前上场名单一致");
      const playerNames = await ensurePlayers(client, input.participants, !existingId);
      const previousRounds = await groupRounds(client, groupId);
      if (!existingId && kind === "extra") {
        const regular = previousRounds.filter(r => !r.revoked && r.kind === "regular");
        const totals = settleGroup(previousRounds, group.regular_count, "draw").federationScores;
        if (scheme.tieMode !== "extra" || regular.length !== group.regular_count || totals.a !== totals.b)
          bad("仅平局且启用加赛时可以记录加赛");
      }
      let candidate: GroupRound[] = previousRounds.filter(r => r.id !== existingId).concat({
        id: existingId ?? "candidate", kind, slot, revoked: false, input, result,
      });
      const existingExtras = candidate.filter(r => r.kind === "extra" && !r.revoked && !r.excluded);
      const withoutExtras = candidate.filter(r => r.kind === "regular");
      const regularResult = settleGroup(withoutExtras, group.regular_count, "draw");
      const unnecessaryExtras = kind === "regular" && existingExtras.length > 0 &&
        regularResult.status === "settled" && regularResult.outcome !== "draw";
      if (unnecessaryExtras) {
        if (p.extraPolicy !== "keep" && p.extraPolicy !== "revoke")
          bad("请明确选择保留或撤销不再必要的加赛");
        candidate = candidate.map(r => r.kind === "extra" ? p.extraPolicy === "revoke"
          ? { ...r, revoked: true } : { ...r, excluded: true } : r);
      }
      settleGroup(candidate, group.regular_count, scheme.tieMode);
      const id = existingId ?? randomUUID();
      if (old) {
        const oldPlayers = await client.query("select player_id,player_name_snapshot from public.gouji_round_players where round_id=$1", [id]);
        const oldNames = Object.fromEntries(oldPlayers.rows.map(row => [row.player_id, row.player_name_snapshot]));
        await client.query("insert into public.gouji_round_revisions(round_id,previous_version,reason,previous_data) values($1,$2,$3,$4)",
          [id, old.row_version, reason(p.editReason), { input: old.input, result: old.result, playerNames: oldNames }]);
        await client.query("update public.gouji_rounds set input=$2,result=$3,updated_at=now(),row_version=row_version+1 where id=$1",
          [id, input, result]);
        await client.query("delete from public.gouji_round_players where round_id=$1", [id]);
      } else {
        await client.query("insert into public.gouji_rounds(id,group_id,kind,slot,lineup_version,input,result) values($1,$2,$3,$4,$5,$6,$7)",
          [id, groupId, kind, slot, lineup.version, input, result]);
      }
      await insertRoundPlayers(client, id, input, result, playerNames);
      if (unnecessaryExtras && p.extraPolicy === "revoke") {
        const revokeReason = `常规局修订后不再需要加赛：${existingId ? reason(p.editReason) : "补录常规局"}`;
        for (const extra of existingExtras) await client.query(
          "update public.gouji_rounds set revoked_at=now(),revoke_reason=$2,row_version=row_version+1 where id=$1",
          [extra.id, revokeReason]);
      } else if (unnecessaryExtras && p.extraPolicy === "keep") {
        const excludeReason = `常规局修订后保留加赛历史但不计分：${existingId ? reason(p.editReason) : "补录常规局"}`;
        for (const extra of existingExtras) await client.query(
          "update public.gouji_rounds set excluded_at=now(),exclude_reason=$2,row_version=row_version+1 where id=$1",
          [extra.id, excludeReason]);
      }
      await syncGroup(client, groupId);
      return { entityId: id };
    }
    case "gouji.round.revoke": {
      const id = uuid(p.roundId);
      const rows = await client.query("select group_id,revoked_at from public.gouji_rounds where id=$1", [id]);
      if (!rows.rowCount || rows.rows[0].revoked_at) bad("已撤销或不存在的局不能再次撤销");
      await getGroup(client, rows.rows[0].group_id);
      await client.query("update public.gouji_rounds set revoked_at=now(),revoke_reason=$2,row_version=row_version+1 where id=$1", [id, reason(p.reason)]);
      await syncGroup(client, rows.rows[0].group_id);
      return { entityId: id };
    }
    case "gouji.group.delete": {
      const groupId = uuid(p.groupId);
      await getGroup(client, groupId);
      await client.query("update public.gouji_groups set deleted_at=now(),delete_reason=$2,updated_at=now() where id=$1", [groupId, reason(p.reason)]);
      await client.query("delete from public.gouji_group_players where group_id=$1", [groupId]);
      return { entityId: groupId };
    }
    default: throw new ApiError(400, "未知够级操作");
  }
}
