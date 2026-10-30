import { randomUUID } from "node:crypto";
import type { Command } from "../src/contracts/api";
import { DEFAULT_RULES, replay, settle, validateInput, validatePlayers, validateRules,
  type RoundEntry, type RoundInput, type Rules } from "../src/games/doudizhu/core";
import type { DoudizhuData, DoudizhuRoom } from "../src/games/doudizhu/model";
import type { DbClient } from "./postgres/pool";
import { ApiError } from "./errors";

const fail = (message: string): never => { throw new ApiError(400, message); };
const object = (raw: unknown): Record<string, unknown> => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("斗地主请求格式无效");
  return raw as Record<string, unknown>;
};
const uuid = (raw: unknown): string => {
  if (typeof raw !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw)) fail("记录 ID 无效");
  return raw as string;
};
const title = (raw: unknown, label: string, max = 100): string => {
  if (typeof raw !== "string" || !raw.trim() || raw.length > max) fail(`请填写有效${label}`);
  return (raw as string).trim();
};
const players = (raw: unknown): [string, string, string] => {
  if (!Array.isArray(raw)) fail("请选择三名不同玩家");
  const ids = (raw as unknown[]).map(uuid);
  validatePlayers(ids);
  return ids;
};
const rules = (raw: unknown, version: number): Rules => {
  const rule = { ...object(raw), version } as unknown as Rules;
  validateRules(rule);
  return rule;
};
async function ensurePlayers(client: DbClient, ids: readonly string[]): Promise<void> {
  const found = await client.query("select id,active from public.players where id=any($1::uuid[])", [ids]);
  if (found.rows.length !== 3 || found.rows.some(row => !row.active)) fail("请选择三名可用玩家");
}
async function roomRow(client: DbClient, id: string) {
  const rows = await client.query("select r.*,c.players,c.membership_version,c.rules,c.rules_version from public.rooms r join public.doudizhu_room_configs c on c.room_id=r.id where r.id=$1 and r.game_type='doudizhu'", [id]);
  if (!rows.rowCount) throw new ApiError(404, "斗地主房间不存在");
  return rows.rows[0];
}
async function entries(client: DbClient, roomId: string): Promise<RoundEntry[]> {
  const rows = await client.query("select * from public.doudizhu_rounds where room_id=$1 order by sequence", [roomId]);
  return rows.rows.map(row => ({ id: row.id, input: row.input as RoundInput, rules: row.rules_snapshot as Rules,
    createdAt: new Date(row.created_at).toISOString(), createdBy: row.created_by,
    revoked: !!row.revoked_at, reason: row.reason ?? undefined, revisions: row.revisions }));
}
async function nextSequence(client: DbClient, roomId: string): Promise<number> {
  const rows = await client.query("select coalesce(max(sequence),0)+1 as next from public.doudizhu_rounds where room_id=$1", [roomId]);
  return Number(rows.rows[0].next);
}
export async function loadDoudizhuData(client: DbClient): Promise<DoudizhuData> {
  const [revision, people, rooms, versions, memberships] = await Promise.all([
    client.query("select revision from public.scorekeeper_state where id=true"),
    client.query("select id,name,active,created_at from public.players order by created_at,id"),
    client.query("select r.*,c.players,c.rules from public.rooms r join public.doudizhu_room_configs c on c.room_id=r.id where r.game_type='doudizhu' order by r.created_at,id"),
    client.query("select room_id,snapshot from public.doudizhu_rule_versions order by room_id,version"),
    client.query("select room_id,version,players,created_at from public.doudizhu_memberships order by room_id,version"),
  ]);
  const mapped: DoudizhuRoom[] = [];
  for (const row of rooms.rows) {
    const history = await entries(client, row.id);
    mapped.push({ id: row.id, name: row.name, status: row.status, createdAt: new Date(row.created_at).toISOString(),
      players: row.players, memberships: memberships.rows.filter(item => item.room_id === row.id)
        .map(item => ({ version: item.version, players: item.players, at: new Date(item.created_at).toISOString() })),
      rules: row.rules, ruleVersions: versions.rows.filter(item => item.room_id === row.id).map(item => item.snapshot as Rules),
      entries: history, result: replay(history) });
  }
  return { revision: Number(revision.rows[0].revision), players: people.rows.map(p => ({ id: p.id, name: p.name,
    active: p.active, createdAt: new Date(p.created_at).toISOString() })), rooms: mapped };
}
export async function applyDoudizhuCommand(client: DbClient, command: Command, actorId?: string): Promise<{ entityId?: string }> {
  const p = object(command.payload);
  if (command.action === "doudizhu.room.create") {
    const ids = players(p.players), rule = rules(p.rules ?? DEFAULT_RULES, 1), id = randomUUID();
    await ensurePlayers(client, ids);
    await client.query("insert into public.rooms(id,name,game_type,status,current_membership_version,current_config_version) values($1,$2,'doudizhu','active',null,null)", [id, title(p.name, "房间名称")]);
    await client.query("insert into public.doudizhu_room_configs(room_id,players,rules) values($1,$2,$3)", [id, ids, rule]);
    await client.query("insert into public.doudizhu_memberships(room_id,version,players) values($1,1,$2)", [id, ids]);
    await client.query("insert into public.doudizhu_rule_versions(room_id,version,snapshot) values($1,1,$2)", [id, rule]);
    return { entityId: id };
  }
  const roomId = uuid(p.roomId), room = await roomRow(client, roomId);
  if (command.action === "doudizhu.room.rules") {
    if (room.status === "ended") fail("已结束房间不能修改规则");
    const rule = rules(p.rules, Number(room.rules_version) + 1);
    await client.query("update public.doudizhu_room_configs set rules=$2,rules_version=$3 where room_id=$1", [roomId, rule, rule.version]);
    await client.query("insert into public.doudizhu_rule_versions(room_id,version,snapshot) values($1,$2,$3)", [roomId, rule.version, rule]);
    return { entityId: roomId };
  }
  if (command.action === "doudizhu.room.players") {
    if (room.status !== "active") fail("当前房间不能更换玩家");
    const ids = players(p.players);
    await ensurePlayers(client, ids);
    const version = Number(room.membership_version) + 1;
    await client.query("update public.doudizhu_room_configs set players=$2,membership_version=$3 where room_id=$1", [roomId, ids, version]);
    await client.query("insert into public.doudizhu_memberships(room_id,version,players) values($1,$2,$3)", [roomId, version, ids]);
    return { entityId: roomId };
  }
  if (command.action === "doudizhu.room.rename") {
    await client.query("update public.rooms set name=$2 where id=$1", [roomId, title(p.name, "房间名称")]);
    return { entityId: roomId };
  }
  if (command.action === "doudizhu.room.status") {
    if (room.status === "ended" || !["active", "paused", "ended"].includes(String(p.status))) fail("房间状态无效");
    await client.query("update public.rooms set status=$2,ended_at=case when $2='ended' then now() else null end where id=$1", [roomId, p.status]);
    return { entityId: roomId };
  }
  if (command.action === "doudizhu.round.save") {
    const input = object(p.input) as unknown as RoundInput;
    const existingId = p.roundId === undefined ? null : uuid(p.roundId);
    const history = await entries(client, roomId);
    const old = existingId ? history.find(item => item.id === existingId && !item.revoked) : undefined;
    if (existingId && !old) fail("对局不存在或已撤销");
    if (!existingId && room.status !== "active") fail("当前房间不能新增对局");
    const chosen = old?.rules ?? room.rules as Rules;
    validateInput(input, chosen);
    if (old && (input.players.length !== old.input.players.length || input.players.some(id => !old.input.players.includes(id))))
      fail("历史更正不能改变本局上场玩家，请撤销后重新录入");
    if (!old && input.players.some(id => !room.players.includes(id))) fail("本局玩家与当前房间名单不符");
    const id = existingId ?? randomUUID(), result = settle(id, input, chosen);
    if (old) {
      const why = title(p.reason, "历史修改原因", 1000);
      const revisions = [...(old.revisions ?? []), { input: old.input, reason: why, at: new Date().toISOString() }];
      await client.query("update public.doudizhu_rounds set input=$2,result_snapshot=$3,reason=$4,revisions=$5 where id=$1", [id, input, result, why, revisions]);
    } else await client.query("insert into public.doudizhu_rounds(id,room_id,sequence,input,rules_snapshot,result_snapshot,created_by) values($1,$2,$3,$4,$5,$6,$7)",
      [id, roomId, await nextSequence(client, roomId), input, chosen, result, actorId ?? null]);
    return { entityId: id };
  }
  if (command.action === "doudizhu.round.revoke") {
    const id = uuid(p.roundId), history = await entries(client, roomId), old = history.find(item => item.id === id && !item.revoked);
    if (!old) fail("对局不存在或已撤销");
    const why = title(p.reason, "撤销原因", 1000);
    await client.query("update public.doudizhu_rounds set revoked_at=now(),reason=$2 where id=$1", [id, why]);
    return { entityId: id };
  }
  return fail("未知斗地主操作");
}
