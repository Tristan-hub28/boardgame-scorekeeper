import { randomUUID } from "node:crypto";
import type { Command } from "../src/contracts/api";
import { DEFAULT_RULES, replay, validateHand, validateLineup, validateRules,
  type Entry, type HandInput, type Rules } from "../src/games/guandan/core";
import type { GuandanData, GuandanRoom } from "../src/games/guandan/model";
import type { DbClient } from "./postgres/pool";
import { ApiError } from "./errors";

const fail = (message: string): never => { throw new ApiError(400, message); };
const object = (raw: unknown): Record<string, unknown> => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("掼蛋请求格式无效");
  return raw as Record<string, unknown>;
};
const uuid = (raw: unknown): string => {
  if (typeof raw !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw)) fail("记录 ID 无效");
  return raw as string;
};
const text = (raw: unknown, label: string, max = 100): string => {
  if (typeof raw !== "string" || !raw.trim() || raw.length > max) fail(`请填写有效${label}`);
  return (raw as string).trim();
};
const levels = (raw: unknown): [number, number] => {
  if (!Array.isArray(raw) || raw.length !== 2 || raw.some(n => !Number.isSafeInteger(n) || n < 0 || n > 12))
    fail("两队等级必须在 2 到 A 之间");
  return raw as [number, number];
};
const lineup = (raw: unknown): [string, string, string, string] => {
  if (!Array.isArray(raw)) fail("请选择四名不同玩家");
  const ids = (raw as unknown[]).map(uuid) as [string, string, string, string];
  validateLineup(ids);
  return ids;
};
function rules(raw: unknown, version: number): Rules {
  const result = { ...object(raw), version } as unknown as Rules;
  validateRules(result);
  return result;
}
async function ensurePlayers(client: DbClient, ids: readonly string[]): Promise<void> {
  const found = await client.query("select id,active from public.players where id=any($1::uuid[])", [ids]);
  if (found.rows.length !== 4 || found.rows.some(row => !row.active)) fail("请选择四名可用玩家");
}
async function roomRow(client: DbClient, id: string) {
  const rows = await client.query("select r.*,c.lineup,c.initial_levels,c.rules,c.rules_version,c.finished_manually from public.rooms r join public.guandan_room_configs c on c.room_id=r.id where r.id=$1 and r.game_type='guandan'", [id]);
  if (!rows.rowCount) throw new ApiError(404, "掼蛋房间不存在");
  return rows.rows[0];
}
async function entries(client: DbClient, roomId: string): Promise<Entry[]> {
  const rows = await client.query("select * from public.guandan_entries where room_id=$1 order by sequence", [roomId]);
  return rows.rows.map(row => row.kind === "hand" ? {
    id: row.id, kind: "hand" as const, input: row.input as HandInput, rules: row.rules_snapshot as Rules,
    revoked: !!row.revoked_at, reason: row.reason ?? undefined, revisions: row.revisions,
  } : { id: row.id, kind: "correction" as const, ...row.input, reason: row.reason,
    revoked: !!row.revoked_at });
}
async function state(client: DbClient, roomId: string) {
  const room = await roomRow(client, roomId), history = await entries(client, roomId);
  const result = replay(room.lineup, room.initial_levels, history, room.rules, room.finished_manually);
  return { room, history, result };
}
async function nextSequence(client: DbClient, roomId: string): Promise<number> {
  const rows = await client.query("select coalesce(max(sequence),0)+1 as next from public.guandan_entries where room_id=$1", [roomId]);
  return Number(rows.rows[0].next);
}
export async function loadGuandanData(client: DbClient): Promise<GuandanData> {
  const [revision, players, rooms, ruleRows] = await Promise.all([
    client.query("select revision from public.scorekeeper_state where id=true"),
    client.query("select id,name,active,created_at from public.players order by created_at,id"),
    client.query("select r.*,c.lineup,c.initial_levels,c.rules,c.finished_manually from public.rooms r join public.guandan_room_configs c on c.room_id=r.id where r.game_type='guandan' order by r.created_at,id"),
    client.query("select room_id,snapshot from public.guandan_rule_versions order by room_id,version"),
  ]);
  const mapped: GuandanRoom[] = [];
  for (const row of rooms.rows) {
    const history = await entries(client, row.id);
    mapped.push({ id: row.id, name: row.name, status: row.status,
      createdAt: new Date(row.created_at).toISOString(), lineup: row.lineup,
      initialLevels: row.initial_levels, rules: row.rules, entries: history,
      ruleVersions: ruleRows.rows.filter(item => item.room_id === row.id).map(item => item.snapshot as Rules),
      finishedManually: row.finished_manually,
      result: replay(row.lineup, row.initial_levels, history, row.rules, row.finished_manually) });
  }
  return { revision: Number(revision.rows[0].revision),
    players: players.rows.map(p => ({ id: p.id, name: p.name, active: p.active, createdAt: new Date(p.created_at).toISOString() })),
    rooms: mapped };
}
export async function applyGuandanCommand(client: DbClient, command: Command): Promise<{ entityId?: string }> {
  const p = object(command.payload);
  if (command.action === "guandan.room.create") {
    const ids = lineup(p.lineup), start = levels(p.initialLevels ?? [DEFAULT_RULES.startLevel, DEFAULT_RULES.startLevel]);
    await ensurePlayers(client, ids);
    const rule = rules(p.rules ?? DEFAULT_RULES, 1), id = randomUUID();
    await client.query("insert into public.rooms(id,name,game_type,status,current_membership_version,current_config_version) values($1,$2,'guandan','active',null,null)", [id, text(p.name, "房间名称")]);
    await client.query("insert into public.guandan_room_configs(room_id,lineup,initial_levels,rules) values($1,$2,$3,$4)", [id, ids, start, rule]);
    await client.query("insert into public.guandan_rule_versions(room_id,version,snapshot) values($1,1,$2)", [id, rule]);
    return { entityId: id };
  }
  const roomId = uuid(p.roomId);
  const { room, history, result } = await state(client, roomId);
  if (command.action === "guandan.room.rules") {
    if (room.status === "ended" || result.finished) fail("已结束比赛不能修改规则");
    const rule = rules(p.rules, Number(room.rules_version) + 1);
    await client.query("update public.guandan_room_configs set rules=$2,rules_version=$3 where room_id=$1", [roomId, rule, rule.version]);
    await client.query("insert into public.guandan_rule_versions(room_id,version,snapshot) values($1,$2,$3)", [roomId, rule.version, rule]);
    return { entityId: roomId };
  }
  if (command.action === "guandan.room.status") {
    if (room.status === "ended" || !["active", "paused", "ended"].includes(String(p.status))) fail("房间状态无效");
    await client.query("update public.rooms set status=$2,ended_at=case when $2='ended' then now() else null end where id=$1", [roomId, p.status]);
    return { entityId: roomId };
  }
  if (command.action === "guandan.match.finish") {
    if (room.status !== "active" || result.finished || !result.hands.length) fail("当前比赛无法手动结束");
    await client.query("update public.guandan_room_configs set finished_manually=true where room_id=$1", [roomId]);
    return { entityId: roomId };
  }
  if (command.action === "guandan.level.correct") {
    if (room.status === "ended" || result.finished) fail("已结束比赛不能修正等级，请先更正历史牌局");
    if (p.team !== "a" && p.team !== "b") fail("队伍无效");
    const target = levels([p.level, p.level])[0], why = text(p.reason, "修正原因", 1000), id = randomUUID();
    const entry: Entry = { id, kind: "correction", team: p.team as "a" | "b", level: target, reason: why };
    replay(room.lineup, room.initial_levels, [...history, entry], room.rules, room.finished_manually);
    await client.query("insert into public.guandan_entries(id,room_id,sequence,kind,input,reason) values($1,$2,$3,'correction',$4,$5)",
      [id, roomId, await nextSequence(client, roomId), { team: p.team, level: target }, why]);
    return { entityId: id };
  }
  if (command.action === "guandan.hand.save") {
    const input = object(p.input) as unknown as HandInput;
    validateHand(input, room.lineup);
    const existingId = p.entryId === undefined ? null : uuid(p.entryId);
    if (!existingId && (room.status !== "active" || result.finished)) fail("当前比赛不能新增牌局");
    const previous = existingId ? history.find(e => e.id === existingId && e.kind === "hand") : undefined;
    if (existingId && (!previous || previous.revoked)) fail("牌局不存在或已撤销");
    const chosen = previous?.kind === "hand" ? previous.rules : room.rules as Rules;
    const id = existingId ?? randomUUID();
    const updated: Entry = { id, kind: "hand", input, rules: chosen };
    const next = previous ? history.map(e => e.id === id ? updated : e) : [...history, updated];
    replay(room.lineup, room.initial_levels, next, room.rules, room.finished_manually);
    if (existingId && previous?.kind === "hand") {
      const why = text(p.reason, "历史修改原因", 1000);
      const revisions = [...(previous.revisions ?? []), { input: previous.input, reason: why, at: new Date().toISOString() }];
      await client.query("update public.guandan_entries set input=$2,reason=$3,revisions=$4 where id=$1", [id, input, why, revisions]);
    } else await client.query("insert into public.guandan_entries(id,room_id,sequence,kind,input,rules_snapshot) values($1,$2,$3,'hand',$4,$5)",
      [id, roomId, await nextSequence(client, roomId), input, chosen]);
    return { entityId: id };
  }
  if (command.action === "guandan.entry.revoke") {
    const id = uuid(p.entryId), previous = history.find(e => e.id === id && !e.revoked);
    if (!previous) fail("记录不存在或已撤销");
    const why = text(p.reason, "撤销原因", 1000);
    replay(room.lineup, room.initial_levels, history.map(e => e.id === id ? { ...e, revoked: true } : e), room.rules, room.finished_manually);
    await client.query("update public.guandan_entries set revoked_at=now(),reason=$2 where id=$1", [id, why]);
    return { entityId: id };
  }
  return fail("未知掼蛋操作");
}
