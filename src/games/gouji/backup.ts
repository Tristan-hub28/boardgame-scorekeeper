import { checkBackup, isUuid, object, same } from "../../shared/validation";
import { calculateRound, settleGroup, validateScheme } from "./core/rules";
import type { GroupRound, Scheme } from "./core/types";
import type { GoujiData } from "./model";

export interface GoujiBackup {
  format: "tongzhuo-gouji-backup";
  formatVersion: 1;
  exportedAt: string;
  data: GoujiData;
}

export function makeGoujiBackup(data: GoujiData): GoujiBackup {
  return { format: "tongzhuo-gouji-backup", formatVersion: 1,
    exportedAt: new Date().toISOString(), data };
}

export function parseGoujiBackup(raw: unknown): GoujiBackup {
  const backup = object(raw, "backup", ["format", "formatVersion", "exportedAt", "data"]);
  checkBackup(backup.format === "tongzhuo-gouji-backup" && backup.formatVersion === 1,
    "backup", "不支持的够级备份版本或类型");
  checkBackup(typeof backup.exportedAt === "string" && Number.isFinite(Date.parse(backup.exportedAt)),
    "backup.exportedAt", "导出时间无效");
  const data = object(backup.data, "data", ["revision", "players", "schemes", "rooms", "groups", "rounds"]);
  checkBackup(Number.isSafeInteger(data.revision) && (data.revision as number) >= 0, "data.revision", "数据版本无效");
  for (const key of ["players", "schemes", "rooms", "groups", "rounds"] as const)
    checkBackup(Array.isArray(data[key]), `data.${key}`, "必须为列表");
  const typed = data as unknown as GoujiData;
  checkBackup(typed.players.length <= 1000 && typed.schemes.length <= 1000 && typed.rooms.length <= 200 &&
    typed.groups.length <= 2000 && typed.rounds.length <= 10000, "data", "备份数量超出限制");
  const unique = (ids: string[], path: string) => checkBackup(new Set(ids).size === ids.length, path, "ID 重复");
  unique(typed.players.map(p => p.id), "players");
  unique(typed.schemes.map(s => `${s.id}:${s.version}`), "schemes");
  unique(typed.rooms.map(r => r.id), "rooms");
  unique(typed.groups.map(g => g.id), "groups");
  unique(typed.rounds.map(r => r.id), "rounds");
  const playerIds = new Set(typed.players.map(p => p.id));
  for (const p of typed.players) checkBackup(isUuid(p.id) && typeof p.name === "string" && p.name.trim() &&
    typeof p.active === "boolean" && Number.isFinite(Date.parse(p.createdAt)), "players", "玩家记录无效");
  const schemes = new Map<string, Scheme>();
  for (const s of typed.schemes) {
    checkBackup(isUuid(s.id), "schemes", "方案 ID 无效");
    validateScheme(s);
    schemes.set(`${s.id}:${s.version}`, s);
  }
  const rooms = new Map(typed.rooms.map(r => [r.id, r]));
  for (const room of typed.rooms) {
    checkBackup(isUuid(room.id) && typeof room.name === "string" && room.name.trim() &&
      ["active", "paused", "ended"].includes(room.status) && Number.isFinite(Date.parse(room.createdAt)) &&
      Array.isArray(room.lineups) && room.lineups.length > 0 && room.regularCount >= 1 && room.regularCount <= 5,
      "rooms", "房间记录无效");
    checkBackup(same(schemes.get(`${room.scheme.id}:${room.scheme.version}`), room.scheme), "rooms", "房间方案版本无效");
    unique(room.lineups.map(l => String(l.version)), "room.lineups");
    for (const lineup of room.lineups) {
      checkBackup(Number.isSafeInteger(lineup.version) && lineup.version > 0 &&
        Number.isSafeInteger(lineup.groupNumber) && lineup.groupNumber > 0 &&
        Number.isFinite(Date.parse(lineup.changedAt)) && lineup.participants?.length === 6,
        "room.lineups", "换人记录无效");
      checkBackup(new Set(lineup.participants.map(p => p.playerId)).size === 6 &&
        lineup.participants.filter(p => p.federation === "a").length === 3 &&
        lineup.participants.every(p => playerIds.has(p.playerId) && ["a", "b"].includes(p.federation)),
        "room.lineups", "联邦人数或玩家引用无效");
    }
  }
  const groups = new Map(typed.groups.map(g => [g.id, g]));
  unique(typed.groups.map(g => `${g.roomId}:${g.number}`), "groups.number");
  for (const group of typed.groups) {
    checkBackup(isUuid(group.id) && rooms.has(group.roomId) && Number.isSafeInteger(group.number) && group.number > 0 &&
      Number.isSafeInteger(group.regularCount) && group.regularCount >= 1 && group.regularCount <= 5 &&
      Number.isFinite(Date.parse(group.createdAt)) && Number.isFinite(Date.parse(group.updatedAt)) &&
      Array.isArray(group.revisions), "groups", "组记录无效");
    checkBackup(same(schemes.get(`${group.scheme.id}:${group.scheme.version}`), group.scheme),
      "groups", "组方案快照无效");
    for (const revision of group.revisions) checkBackup(typeof revision.reason === "string" && revision.reason.trim() &&
      Number.isFinite(Date.parse(revision.at)) && Number.isSafeInteger(revision.previousRegularCount),
      "group.revisions", "组修订无效");
  }
  for (const round of typed.rounds) {
    const group = groups.get(round.groupId);
    checkBackup(isUuid(round.id) && !!group && ["regular", "extra"].includes(round.kind) &&
      Number.isSafeInteger(round.slot) && round.slot > 0 && Number.isSafeInteger(round.lineupVersion) &&
      Number.isFinite(Date.parse(round.createdAt)) && Number.isFinite(Date.parse(round.updatedAt)) &&
      Array.isArray(round.revisions), "rounds", "局记录无效");
    checkBackup(rooms.get(group!.roomId)!.lineups.some(l => l.version === round.lineupVersion),
      "rounds.lineupVersion", "名单版本缺失");
    const calculated = calculateRound(round.input, group!.scheme);
    checkBackup(same(calculated, round.result) && round.input.participants.every(p => playerIds.has(p.playerId)) &&
      Object.keys(round.playerNames).length === 6 && round.input.participants.every(p =>
        typeof round.playerNames[p.playerId] === "string" && !!round.playerNames[p.playerId].trim()),
      "rounds", "参赛者、积分或事件不一致");
    checkBackup(round.rowVersion === round.revisions.length + (round.revokedAt ? 1 : 0) +
      (round.excludedAt ? 1 : 0), "rounds.rowVersion", "修订版本无效");
    for (const revision of round.revisions) checkBackup(typeof revision.reason === "string" && revision.reason.trim() &&
      Number.isFinite(Date.parse(revision.at)) &&
      same(calculateRound(revision.previous.input, group!.scheme), revision.previous.result),
      "round.revisions", "历史修订快照无效");
  }
  for (const group of typed.groups) {
    const rounds: GroupRound[] = typed.rounds.filter(r => r.groupId === group.id).map(r => ({
      id: r.id, kind: r.kind, slot: r.slot, revoked: !!r.revokedAt, excluded: !!r.excludedAt,
      input: r.input, result: r.result,
    }));
    checkBackup(same(settleGroup(rounds, group.regularCount, group.scheme.tieMode), group.result),
      "groups.result", "组级结果与有效局不一致");
  }
  return raw as GoujiBackup;
}
