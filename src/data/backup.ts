import type { Database, Round, RoundData, Scheme } from "../domain/types";
import { calculate, validateScheme } from "../domain/rules";

export const BACKUP_FORMAT = "tongzhuo-scorekeeper-backup";
export const BACKUP_LIMITS = { bytes: 2 * 1024 * 1024, players: 1000, rooms: 200, schemes: 1000, rounds: 2000, events: 10000, restoreSteps: 20 };
export interface RoomReference { membershipVersion: number; configVersion: number; }
export interface RoundReference extends RoomReference {
  rowVersion: number;
  playerVersion: number;
  previousVersions: number[];
}
export interface BackupReferences {
  rooms: Record<string, RoomReference>;
  rounds: Record<string, RoundReference>;
}
export interface Backup {
  format: typeof BACKUP_FORMAT;
  formatVersion: 1 | 2;
  exportedAt: string;
  sourceInstanceId: string | null;
  data: Database;
  references: BackupReferences;
}
export class BackupError extends Error {
  constructor(public path: string, message: string) { super(`${path}：${message}`); }
}
export const checkBackup = (ok: unknown, path: string, message: string): void => {
  if (!ok) throw new BackupError(path, message);
};
export const isUuid = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([,v]) => v !== undefined)
    .sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
export function object(value: unknown, path: string, fields: string[]): Record<string, unknown> {
  checkBackup(value && typeof value === "object" && !Array.isArray(value), path, "应为对象");
  const result = value as Record<string, unknown>;
  for (const key of Object.keys(result)) checkBackup(fields.includes(key), `${path}.${key}`, "不支持的字段");
  return result;
}
const text = (v: unknown, p: string, max: number, empty = false) => checkBackup(
  typeof v === "string" && v.length <= max && (empty || !!v.trim()), p, `应为${empty ? "可空的" : "非空的"}文本，最多 ${max} 字`);
const uuid = (v: unknown, p: string) => checkBackup(isUuid(v), p, "不是受支持的 UUID（不支持 V0.1 非 UUID 本地记录）");
const integer = (v: unknown, p: string, min = 0) => checkBackup(Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= 2147483647, p, "整数或版本无效");
function date(v: unknown, p: string): string {
  checkBackup(typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v)), p, "时间必须包含日期、时间和时区");
  const stamp = v as string, calendar = new Date(`${stamp.slice(0,10)}T00:00:00.000Z`);
  checkBackup(calendar.toISOString().slice(0,10) === stamp.slice(0,10) && Number(stamp.slice(11,13)) < 24, p, "日期或小时不存在");
  return new Date(v as string).toISOString();
}
function list(v: unknown, p: string, max: number): unknown[] {
  checkBackup(Array.isArray(v) && v.length <= max, p, `应为数组，最多 ${max} 条`);
  return v as unknown[];
}
function lineup(v: unknown, p: string) {
  const ids = list(v, p, 5);
  checkBackup(ids.length === 5 && new Set(ids).size === 5, p, "必须是五位不同玩家");
  ids.forEach((id, i) => uuid(id, `${p}[${i}]`));
}
function scheme(v: unknown, p: string): Scheme {
  const s = object(v, p, ["id", "version", "name", "gameType", "createdAt", "base", "bonuses", "adjustments", "multiplier", "solo"]);
  uuid(s.id, `${p}.id`); integer(s.version, `${p}.version`, 1); text(s.name, `${p}.name`, 100);
  checkBackup(s.name === (s.name as string).trim(), p, "方案名称不能带首尾空白");
  s.createdAt = date(s.createdAt, `${p}.createdAt`);
  for (const [base, roles] of [[s.base, ["emperor", "guard", "civilian"]], ...(s.solo === undefined ? [] : [[object(s.solo, `${p}.solo`, ["base", "adjustments"]).base, ["emperor", "civilian"]]])] as [unknown, string[]][]) {
    const b = object(base, `${p}.base`, ["royal", "draw", "civilian"]);
    for (const o of ["royal", "draw", "civilian"]) object(b[o], `${p}.base.${o}`, roles);
  }
  object(s.adjustments, `${p}.adjustments`, ["emperor", "guard", "civilian"]);
  if (s.solo !== undefined) object((s.solo as Record<string, unknown>).adjustments, `${p}.solo.adjustments`, ["emperor", "civilian"]);
  list(s.bonuses, `${p}.bonuses`, 5);
  try { validateScheme(s as unknown as Scheme); } catch (e) { throw new BackupError(p, (e as Error).message); }
  return s as unknown as Scheme;
}
const dataFields = ["ruleVersion", "playerIds", "playerNames", "emperorId", "guardId", "order", "outcome", "scheme", "mode", "autoScores", "finalScores", "adjustmentReason"];
export function roundData(r: Round): RoundData {
  return Object.fromEntries(dataFields.map(k => [k, r[k as keyof RoundData]])) as unknown as RoundData;
}
function validateRoundData(v: unknown, p: string, extra: string[] = []): RoundData {
  const r = object(v, p, [...dataFields, ...extra]);
  if (r.ruleVersion === undefined) r.ruleVersion = 1;
  checkBackup(r.ruleVersion === 1 || r.ruleVersion === 2, `${p}.ruleVersion`, "不支持的胜负规则版本");
  lineup(r.playerIds, `${p}.playerIds`); lineup(r.order, `${p}.order`);
  uuid(r.emperorId, `${p}.emperorId`); uuid(r.guardId, `${p}.guardId`);
  scheme(r.scheme, `${p}.scheme`); text(r.adjustmentReason, `${p}.adjustmentReason`, 1000, true);
  const typed = r as unknown as RoundData;
  for (const key of ["playerNames", "autoScores", "finalScores"] as const) {
    const scores = object(r[key], `${p}.${key}`, typed.playerIds);
    checkBackup(Object.keys(scores).length === 5, `${p}.${key}`, "须完整对应五名玩家");
    for (const id of typed.playerIds) {
      if (key === "playerNames") text(scores[id], `${p}.${key}.${id}`, 30);
      else {
        const n = scores[id];
        checkBackup(typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e13 && Number(n.toFixed(2)) === n, `${p}.${key}.${id}`, "积分须有限、最多两位小数且绝对值不超过 10^13");
      }
    }
  }
  try {
    const expected = calculate(typed.playerIds, typed.emperorId, typed.guardId, typed.order, typed.scheme, typed.mode, typed.ruleVersion);
    checkBackup(expected.outcome === typed.outcome && same(expected.autoScores, typed.autoScores), p, "胜负或自动分与原局规则、积分方案不一致，不会自动修正");
    checkBackup(same(typed.autoScores, typed.finalScores) || !!typed.adjustmentReason.trim(), p, "手动改分缺少原因");
  } catch (e) { if (e instanceof BackupError) throw e; throw new BackupError(p, (e as Error).message); }
  return typed;
}
export function parseBackup(value: unknown, enforceImportLimits = true): Backup {
  // Bound recursion before canonicalization/cloning, including unexpected fields.
  let nodes = 0;
  const walk = (v: unknown, depth: number) => {
    checkBackup(depth <= 24 && (++nodes <= 300000 || !enforceImportLimits), "文件", "嵌套过深或数据量超限");
    if (v && typeof v === "object") for (const [k, child] of Object.entries(v)) {
      checkBackup(!["__proto__", "constructor", "prototype"].includes(k), "文件", "包含不允许的对象字段"); walk(child, depth + 1);
    }
  };
  walk(value, 0);
  if (enforceImportLimits) checkBackup(new TextEncoder().encode(JSON.stringify(value)).length <= BACKUP_LIMITS.bytes, "文件", "超过 2 MiB 限制");
  const copy: unknown = structuredClone(value);
  checkBackup(copy && typeof copy === "object" && !Array.isArray(copy), "文件", "不是 JSON 备份对象");
  const legacy = !Object.hasOwn(copy as object, "format");
  const envelope = legacy ? null : object(copy, "备份", ["format", "formatVersion", "exportedAt", "sourceInstanceId", "data", "references"]);
  if (envelope) {
    checkBackup(envelope.format === BACKUP_FORMAT && [1,2].includes(envelope.formatVersion as number), "备份", "不支持的系统标识或备份格式版本");
    date(envelope.exportedAt, "备份.exportedAt");
    if (envelope.sourceInstanceId !== null) uuid(envelope.sourceInstanceId, "备份.sourceInstanceId");
  }
  const d = object(envelope ? envelope.data : copy, "data", ["schemaVersion", "revision", "players", "rooms", "rounds", "schemes"]);
  checkBackup(d.schemaVersion === 1, "data.schemaVersion", "不支持的数据结构版本"); integer(d.revision, "data.revision");
  for (const [key, max] of Object.entries(BACKUP_LIMITS)) {
    if (!["players", "rooms", "schemes", "rounds"].includes(key)) continue;
    list(d[key], `data.${key}`, enforceImportLimits ? max : Infinity);
  }
  const db = d as unknown as Database;
  const unique = (keys: string[], p: string) => checkBackup(new Set(keys).size === keys.length, p, "文件内部存在重复 ID 或版本，即使内容相同也须先修复备份");
  for (const [i, player] of db.players.entries()) {
    const p = `players[${i}]`;
    object(player, p, ["id", "name", "active", "createdAt"]); uuid(player.id, `${p}.id`); text(player.name, `${p}.name`, 30);
    checkBackup(player.name === player.name.trim() && typeof player.active === "boolean", p, "昵称或启用状态无效");
    player.createdAt = date(player.createdAt, `${p}.createdAt`);
  }
  db.schemes.forEach((s,i) => scheme(s, `schemes[${i}]`));
  const playerIds = new Set(db.players.map(p => p.id));
  const schemes = new Map(db.schemes.map(s => [`${s.id}:${s.version}`, s]));
  const checkScheme = (s: Scheme, p: string) => checkBackup(same(schemes.get(`${s.id}:${s.version}`), s), p, "积分方案版本缺失或快照内容冲突");
  const checkPlayers = (ids: string[], p: string) => ids.forEach(id => checkBackup(playerIds.has(id), p, `引用了不存在的玩家 ${id}`));
  let events = 0;
  for (const [i, room] of db.rooms.entries()) {
    const p = `rooms[${i}]`;
    object(room, p, ["id", "name", "gameType", "status", "createdAt", "endedAt", "currentPlayerIds", "memberships", "scheme", "mode", "configHistory", ...(envelope?.formatVersion === 2 ? ["archivedAt"] : [])]);
    uuid(room.id, `${p}.id`); text(room.name, `${p}.name`, 100);
    checkBackup(room.name === room.name.trim() && room.gameType === "baohuang" && ["active", "paused", "ended"].includes(room.status), p, "名称、游戏类型或房间状态无效");
    room.createdAt = date(room.createdAt, `${p}.createdAt`);
    if (room.endedAt !== undefined) room.endedAt = date(room.endedAt, `${p}.endedAt`);
    checkBackup((room.status === "ended") === (room.endedAt !== undefined) && (!room.endedAt || room.endedAt >= room.createdAt), p, "结束状态与时间不一致");
    if (room.archivedAt !== undefined) {
      room.archivedAt = date(room.archivedAt, `${p}.archivedAt`);
      checkBackup(room.status === "ended" && room.archivedAt >= room.endedAt!,p,"只有已结束房间可以归档，归档时间不能早于结束时间");
    }
    lineup(room.currentPlayerIds, `${p}.currentPlayerIds`); checkPlayers(room.currentPlayerIds, p);
    scheme(room.scheme, `${p}.scheme`); checkScheme(room.scheme, p);
    checkBackup(["standard", "combined"].includes(room.mode), p, "计分模式无效");
    for (const m of list(room.memberships, `${p}.memberships`, enforceImportLimits ? BACKUP_LIMITS.events : Infinity) as typeof room.memberships) {
      object(m, `${p}.memberships`, ["at", "playerIds"]); m.at = date(m.at, p); lineup(m.playerIds, p); checkPlayers(m.playerIds, p); events++;
    }
    for (const c of list(room.configHistory, `${p}.configHistory`, enforceImportLimits ? BACKUP_LIMITS.events : Infinity) as typeof room.configHistory) {
      object(c, `${p}.configHistory`, ["at", "scheme", "mode"]); c.at = date(c.at, p); scheme(c.scheme, p); checkScheme(c.scheme, p);
      checkBackup(["standard", "combined"].includes(c.mode), p, "配置历史计分模式无效"); events++;
    }
    for (const history of [room.memberships, room.configHistory]) {
      checkBackup(history.length > 0 && history.every((h,index) => h.at >= room.createdAt && (!index || h.at >= history[index-1].at)), p, "版本历史为空或时间顺序错误");
    }
  }
  for (const [i,r] of db.rounds.entries()) {
    const p = `rounds[${i}]`;
    validateRoundData(r, p, ["id", "roomId", "gameType", "number", "createdAt", "updatedAt", "revokedAt", "revokeReason", "revisions"]);
    uuid(r.id, `${p}.id`); uuid(r.roomId, `${p}.roomId`); integer(r.number, `${p}.number`, 1);
    checkBackup(r.gameType === "baohuang", p, "游戏类型无效");
    r.createdAt = date(r.createdAt, `${p}.createdAt`); r.updatedAt = date(r.updatedAt, `${p}.updatedAt`);
    checkBackup(r.updatedAt >= r.createdAt, p, "修改时间早于创建时间");
    if (r.revokedAt !== undefined) { r.revokedAt = date(r.revokedAt, `${p}.revokedAt`); text(r.revokeReason, `${p}.revokeReason`, 1000); checkBackup(r.revokedAt >= r.updatedAt, p, "撤销时间无效"); }
    else checkBackup(r.revokeReason === undefined, p, "没有撤销时间却有撤销原因");
    list(r.revisions, `${p}.revisions`, enforceImportLimits ? BACKUP_LIMITS.events : Infinity);
    for (const [j,h] of r.revisions.entries()) {
      object(h, `${p}.revisions[${j}]`, ["at", "reason", "previous"]); h.at = date(h.at, p); text(h.reason, p, 1000);
      validateRoundData(h.previous, `${p}.revisions[${j}].previous`);
      checkBackup(h.at >= r.createdAt && h.at <= r.updatedAt && (!j || h.at >= r.revisions[j-1].at), p, "修订时间顺序错误");
      checkBackup(same(h.previous.playerIds, r.playerIds) && same(h.previous.playerNames, r.playerNames) && same(h.previous.scheme, r.scheme) && h.previous.ruleVersion === r.ruleVersion && h.previous.mode === r.mode, p, "历史修订改变了原局不可变名单、规则或方案");
      events++;
    }
    checkPlayers(r.playerIds, p); checkScheme(r.scheme, p);
  }
  checkBackup(!enforceImportLimits || events <= BACKUP_LIMITS.events, "文件", "成员、配置和修订总量超过 10000 条");
  unique(db.players.map(p => p.id), "players"); unique(db.rooms.map(r => r.id), "rooms");
  unique(db.schemes.map(s => `${s.id}:${s.version}`), "schemes"); unique(db.rounds.map(r => r.id), "rounds");
  unique(db.rounds.map(r => `${r.roomId}:${r.number}`), "rounds 局号");
  const references = envelope ? validateReferences(envelope.references, db) : inferReferences(db);
  db.players.sort((a,b) => a.id.localeCompare(b.id)); db.rooms.sort((a,b) => a.id.localeCompare(b.id));
  db.rounds.sort((a,b) => a.id.localeCompare(b.id)); db.schemes.sort((a,b) => a.id.localeCompare(b.id) || a.version-b.version);
  return { format: BACKUP_FORMAT, formatVersion: envelope?.formatVersion === 2 ? 2 : 1,
    exportedAt: envelope ? date(envelope.exportedAt, "exportedAt") : "1970-01-01T00:00:00.000Z",
    sourceInstanceId: envelope ? envelope.sourceInstanceId as string | null : null, data: db, references };
}

export function inferReferences(db: Database): BackupReferences {
  const refs: BackupReferences = { rooms: {}, rounds: {} };
  for (const room of db.rooms) {
    // V0.2 always selected the last membership/configuration after appending.
    checkBackup(same(room.currentPlayerIds, room.memberships.at(-1)?.playerIds) && same(room.scheme, room.configHistory.at(-1)?.scheme) && room.mode === room.configHistory.at(-1)?.mode, `房间 ${room.name}`, "旧备份当前状态与末尾版本不一致");
    refs.rooms[room.id] = { membershipVersion: room.memberships.length, configVersion: room.configHistory.length };
  }
  for (const r of db.rounds) {
    const room = db.rooms.find(room => room.id === r.roomId);
    checkBackup(room, `对局 ${r.id}`, "所属房间缺失");
    const resolve = (history: { at: string }[], match: (index: number) => boolean, label: string) => {
      const candidates = history.map((h,i) => ({ h,i })).filter(({ h,i }) => match(i) && h.at <= r.createdAt && (!history[i+1] || r.createdAt <= history[i+1].at));
      checkBackup(candidates.length === 1, `对局 ${r.id}`, `旧备份${label}引用缺失或无法唯一确定，需要含完整引用的新格式备份`);
      return candidates[0].i + 1;
    };
    refs.rounds[r.id] = {
      membershipVersion: resolve(room!.memberships, i => same(room!.memberships[i].playerIds, r.playerIds), "成员版本"),
      configVersion: resolve(room!.configHistory, i => same(room!.configHistory[i].scheme, r.scheme) && room!.configHistory[i].mode === r.mode, "配置版本"),
      rowVersion: r.revisions.length + (r.revokedAt ? 1 : 0), playerVersion: r.revisions.length,
      previousVersions: r.revisions.map((_,i) => i),
    };
  }
  return validateReferences(refs, db);
}
export function validateReferences(value: unknown, db: Database): BackupReferences {
  const refs = object(value, "references", ["rooms", "rounds"]);
  const rooms = object(refs.rooms, "references.rooms", db.rooms.map(r => r.id));
  const rounds = object(refs.rounds, "references.rounds", db.rounds.map(r => r.id));
  checkBackup(Object.keys(rooms).length === db.rooms.length && Object.keys(rounds).length === db.rounds.length, "references", "引用记录不完整");
  for (const room of db.rooms) {
    const p = `房间 ${room.name} 的版本引用`;
    const ref = object(rooms[room.id], p, ["membershipVersion", "configVersion"]);
    integer(ref.membershipVersion, p, 1); integer(ref.configVersion, p, 1);
    const m = room.memberships[(ref.membershipVersion as number)-1], c = room.configHistory[(ref.configVersion as number)-1];
    checkBackup(m && c && same(m.playerIds, room.currentPlayerIds) && same(c.scheme, room.scheme) && c.mode === room.mode, p, "当前名单或方案与版本引用不一致");
  }
  for (const r of db.rounds) {
    const p = `对局 ${r.id} 的版本引用`;
    const room = db.rooms.find(room => room.id === r.roomId); checkBackup(room, p, "所属房间缺失");
    const ref = object(rounds[r.id], p, ["membershipVersion", "configVersion", "rowVersion", "playerVersion", "previousVersions"]);
    for (const key of ["membershipVersion", "configVersion", "rowVersion", "playerVersion"]) integer(ref[key], `${p}.${key}`, key.endsWith("Version") && ["membershipVersion", "configVersion"].includes(key) ? 1 : 0);
    const m = room!.memberships[(ref.membershipVersion as number)-1], c = room!.configHistory[(ref.configVersion as number)-1];
    checkBackup(m && c && same(m.playerIds, r.playerIds) && same(c.scheme, r.scheme) && c.mode === r.mode && m.at <= r.createdAt && c.at <= r.createdAt, p, "原局名单或方案与版本引用不一致");
    checkBackup(ref.rowVersion === r.revisions.length + (r.revokedAt ? 1 : 0) && ref.playerVersion === r.revisions.length && same(ref.previousVersions, r.revisions.map((_,i) => i)), p, "修订编号、行版本或撤销状态不一致");
  }
  return refs as unknown as BackupReferences;
}
