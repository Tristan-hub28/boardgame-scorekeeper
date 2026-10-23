import type { Database, Player, Room, Round, Scheme } from "./types";
import { statistics } from "./store";
import { BACKUP_LIMITS, BackupError, canonical, checkBackup, object, parseBackup, roundData, same,
  type Backup, type RoomReference, type RoundReference } from "../data/backup";

export type ImportKind = "player" | "scheme" | "room" | "membership" | "config" | "round";
export type ImportChoice = "keep" | "replace" | "skip" | "add";
export type ImportChoices = Partial<Record<string, ImportChoice>>;
export type ImportStatus = "new" | "duplicate" | "conflict" | "suspected";
type RoomHead = Omit<Room, "memberships" | "configHistory" | "currentPlayerIds" | "scheme" | "mode"> & RoomReference;
type Member = Room["memberships"][number] & { roomId: string; version: number };
type Config = Room["configHistory"][number] & { roomId: string; version: number };
export interface RoundRecord { round: Round; reference: RoundReference; }
export type ImportValue = Player | Scheme | RoomHead | Member | Config | RoundRecord;
export interface ImportEntry { key: string; kind: ImportKind; label: string; value: ImportValue; }
export interface ImportItem {
  key: string; kind: ImportKind; label: string; status: ImportStatus;
  choice: ImportChoice | "review"; canReplace: boolean; reason?: string;
  candidates: { key: string; label: string }[];
  differences: { field: string; cloud: unknown; backup: unknown }[];
  moreDifferences: number;
}
export interface ImportPreview {
  revision: number;
  items: ImportItem[];
  counts: Record<ImportStatus, number>;
  changes: { added: number; replaced: number; kept: number; skipped: number; duplicate: number };
  blockers: string[];
  pointChanges: { playerId: string; name: string; before: number; after: number }[];
}
export interface ImportPlan { preview: ImportPreview; entries: Map<string, ImportEntry>; after: Backup; changedKeys: string[]; }
export const schemeKey = (s: Scheme) => `scheme:${s.id}:${s.version}`;
export function flattenBackup(backup: Backup): Map<string, ImportEntry> {
  const entries = new Map<string, ImportEntry>();
  const add = (key: string, kind: ImportKind, label: string, value: ImportValue) => entries.set(key, { key, kind, label, value });
  for (const p of backup.data.players) add(`player:${p.id}`, "player", p.name, p);
  for (const s of backup.data.schemes) add(schemeKey(s), "scheme", `${s.name} v${s.version}`, s);
  for (const room of backup.data.rooms) {
    const { memberships, configHistory, currentPlayerIds: _ids, scheme: _scheme, mode: _mode, ...head } = room;
    add(`room:${room.id}`, "room", room.name, { ...head, ...backup.references.rooms[room.id] });
    memberships.forEach((m,i) => add(`membership:${room.id}:${i+1}`, "membership", `${room.name} · 名单 v${i+1}`, { ...m, roomId: room.id, version: i+1 }));
    configHistory.forEach((c,i) => add(`config:${room.id}:${i+1}`, "config", `${room.name} · 配置 v${i+1}`, { ...c, roomId: room.id, version: i+1 }));
  }
  for (const r of backup.data.rounds) add(`round:${r.id}`, "round", `${backup.data.rooms.find(room => room.id === r.roomId)!.name} · 第 ${r.number} 局`, { round: r, reference: backup.references.rounds[r.id] });
  return entries;
}
const prefix = (a: unknown[], b: unknown[]) => a.length <= b.length && a.every((x,i) => same(x,b[i]));
const restoreReason = "备份导入恢复（保留恢复前云端记录）";
function roundIdentity(a: RoundRecord, b: RoundRecord) {
  return ["id", "roomId", "number", "gameType", "createdAt", "playerIds", "playerNames", "scheme", "mode", "ruleVersion"].every(k => same(a.round[k as keyof Round], b.round[k as keyof Round])) &&
    a.reference.membershipVersion === b.reference.membershipVersion && a.reference.configVersion === b.reference.configVersion;
}
function duplicate(source: ImportEntry, target: ImportEntry) {
  if (same(source.value, target.value)) return true;
  if (source.kind !== "round") return false;
  const a = source.value as RoundRecord, b = target.value as RoundRecord;
  const restoration = b.round.revisions.at(-1);
  // A restore appends an audit revision. Reimporting its source must not append again.
  return !!restoration && b.round.revisions.length > a.round.revisions.length && restoration.reason === restoreReason &&
    restoration.at === b.round.updatedAt && roundIdentity(a,b) && same(roundData(a.round), roundData(b.round)) &&
    Boolean(a.round.revokedAt) === Boolean(b.round.revokedAt) && (!b.round.revokedAt || b.round.revokedAt === restoration.at) &&
    a.round.revokeReason === b.round.revokeReason && prefix(a.round.revisions, b.round.revisions);
}
function replacementIssue(source: ImportEntry, target: ImportEntry): string | undefined {
  if (["scheme", "membership", "config"].includes(source.kind)) return "历史版本不可覆盖；请保留云端或暂时跳过，另建版本后再导入相关数据";
  if (source.kind === "player") return (source.value as Player).createdAt !== (target.value as Player).createdAt ? "同一玩家 ID 的创建时间不同，不能覆盖身份" : undefined;
  if (source.kind === "room") {
    const a = source.value as RoomHead, b = target.value as RoomHead;
    if (a.createdAt !== b.createdAt || a.gameType !== b.gameType) return "房间 ID 的创建信息不同，不能覆盖归属";
    if (b.status === "ended" && (a.status !== "ended" || a.endedAt !== b.endedAt)) return "不能通过导入重新开启已结束房间或改写结束时间";
  }
  if (source.kind === "round") {
    const a = source.value as RoundRecord, b = target.value as RoundRecord;
    if (!roundIdentity(a,b)) return "不能更改原局房间、局号、名单、昵称快照、规则版本或积分方案引用";
    if (b.round.revokedAt) return "已撤销对局不能覆盖或重新生效";
    if (!prefix(a.round.revisions, b.round.revisions) && !prefix(b.round.revisions, a.round.revisions)) return "备份与云端修订链分叉，不能覆盖不可变历史";
    if (a.round.revisions.length > b.round.revisions.length && !same(a.round.revisions[b.round.revisions.length].previous, roundData(b.round))) return "备份新增修订的起点与云端当前记录不同";
  }
}
function restoreRound(source: RoundRecord, target: RoundRecord, at: string): RoundRecord {
  const a = source.round, b = target.round;
  if (a.revisions.length > b.revisions.length) return structuredClone(source);
  const round: Round = { ...structuredClone(a), updatedAt: at,
    revisions: [...structuredClone(b.revisions), { at, reason: restoreReason, previous: roundData(b) }],
    ...(a.revokedAt ? { revokedAt: at } : {}) };
  return { round, reference: { ...target.reference, rowVersion: round.revisions.length + (round.revokedAt ? 1 : 0), playerVersion: round.revisions.length, previousVersions: round.revisions.map((_,i) => i) } };
}
function differences(a: unknown, b: unknown) {
  const all: ImportItem["differences"] = [];
  const visit = (left: unknown, right: unknown, path: string) => {
    if (same(left,right)) return;
    if (left && right && typeof left === "object" && typeof right === "object" && !Array.isArray(left) && !Array.isArray(right)) {
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) visit((left as Record<string,unknown>)[key], (right as Record<string,unknown>)[key], path ? `${path}.${key}` : key);
    } else all.push({ field: path || "记录", cloud: left ?? null, backup: right ?? null });
  };
  visit(a,b,"");
  return { differences: all.slice(0,40), moreDifferences: Math.max(0,all.length-40) };
}
function similarity(a: ImportEntry, b: ImportEntry): boolean {
  if (a.key === b.key || a.kind !== b.kind) return false;
  if (a.kind === "player") { const x = a.value as Player, y = b.value as Player; return x.name === y.name && x.createdAt === y.createdAt; }
  if (a.kind === "room") { const x = a.value as RoomHead, y = b.value as RoomHead; return x.name === y.name && x.createdAt === y.createdAt && x.gameType === y.gameType; }
  if (a.kind === "scheme") {
    const { id: _a, ...x } = a.value as Scheme, { id: _b, ...y } = b.value as Scheme; return same(x,y);
  }
  if (a.kind === "round") {
    const x = (a.value as RoundRecord).round, y = (b.value as RoundRecord).round;
    return Math.abs(Date.parse(x.createdAt)-Date.parse(y.createdAt)) <= 5*60000 && same(x.playerIds.slice().sort(), y.playerIds.slice().sort()) &&
      x.emperorId === y.emperorId && x.guardId === y.guardId && same(x.order,y.order) && same(x.finalScores,y.finalScores);
  }
  return false;
}
function assemble(entries: Map<string,ImportEntry>, cloud: Backup): Backup {
  const result = structuredClone(cloud);
  result.data = { schemaVersion: 1, revision: cloud.data.revision, players: [], schemes: [], rooms: [], rounds: [] };
  result.references = { rooms: {}, rounds: {} };
  const byKind = (kind: ImportKind) => [...entries.values()].filter(e => e.kind === kind);
  result.data.players = byKind("player").map(e => e.value as Player);
  result.data.schemes = byKind("scheme").map(e => e.value as Scheme);
  for (const entry of byKind("room")) {
    const { membershipVersion, configVersion, ...head } = entry.value as RoomHead;
    const ms = byKind("membership").map(e => e.value as Member).filter(m => m.roomId === head.id).sort((a,b) => a.version-b.version);
    const cs = byKind("config").map(e => e.value as Config).filter(c => c.roomId === head.id).sort((a,b) => a.version-b.version);
    checkBackup(ms.every((m,i) => m.version === i+1) && cs.every((c,i) => c.version === i+1), head.name, "跳过的版本造成历史编号断层");
    const m = ms[membershipVersion-1], c = cs[configVersion-1];
    checkBackup(m && c, head.name, "当前名单或配置版本缺失");
    result.data.rooms.push({ ...head, currentPlayerIds: m.playerIds, scheme: c.scheme, mode: c.mode,
      memberships: ms.map(({ roomId: _r, version: _v, ...m }) => m), configHistory: cs.map(({ roomId: _r, version: _v, ...c }) => c) });
    result.references.rooms[head.id] = { membershipVersion, configVersion };
  }
  for (const entry of byKind("round")) {
    const { round, reference } = entry.value as RoundRecord;
    result.data.rounds.push(round); result.references.rounds[round.id] = reference;
  }
  return parseBackup(result);
}

export function buildImportPlan(cloud: Backup, source: Backup, choices: ImportChoices = {}, at = new Date().toISOString()): ImportPlan {
  const current = flattenBackup(cloud), incoming = flattenBackup(source), entries = new Map(current);
  // Old files carry no archive intent. Preserve the cloud flag even on a chosen rename restore.
  if (source.formatVersion < 2) for (const entry of incoming.values()) {
    if (entry.kind === "room") {
      const old = current.get(entry.key)?.value as RoomHead | undefined;
      if (old?.archivedAt) (entry.value as RoomHead).archivedAt = old.archivedAt;
    }
  }
  object(choices, "导入选择", [...incoming.keys()]);
  for (const [key,value] of Object.entries(choices)) checkBackup(typeof value === "string" && ["keep","replace","skip","add"].includes(value),key,"无效处理选项");
  const items: ImportItem[] = [], blockers: string[] = [], changedKeys: string[] = [];
  const counts = { new: 0, duplicate: 0, conflict: 0, suspected: 0 };
  const changes = { added: 0, replaced: 0, kept: 0, skipped: 0, duplicate: 0 };
  const candidatesByKind = new Map<ImportKind,ImportEntry[]>();
  for (const entry of [...current.values(), ...incoming.values()]) {
    const list = candidatesByKind.get(entry.kind) ?? []; list.push(entry); candidatesByKind.set(entry.kind,list);
  }
  for (const e of incoming.values()) {
    const old = current.get(e.key);
    const candidates = old ? [] : [...new Map((candidatesByKind.get(e.kind) ?? []).filter(c => similarity(e,c)).map(c => [c.key,c])).values()];
    const status: ImportStatus = old ? (duplicate(e,old) ? "duplicate" : "conflict") : candidates.length ? "suspected" : "new";
    counts[status]++;
    const reason = old && status === "conflict" ? replacementIssue(e,old) : undefined;
    const choice = choices[e.key] ?? (status === "conflict" ? "keep" : status === "suspected" ? "review" : status === "new" ? "add" : "keep");
    checkBackup(["keep", "replace", "skip", "add", "review"].includes(choice), e.key, "无效处理选项");
    checkBackup(choice !== "replace" || status === "conflict", e.key, "只有内容冲突可以选择替换");
    checkBackup(choice !== "add" || status === "new" || status === "suspected", e.key, "已存在的 ID 不能作为新记录插入");
    checkBackup(choice !== "keep" || !!old, e.key, "云端不存在该 ID，请明确新增或跳过");
    const item: ImportItem = { key: e.key, kind: e.kind, label: e.label, status, choice, canReplace: status === "conflict" && !reason, reason,
      candidates: candidates.slice(0,5).map(c => ({ key: c.key, label: c.label })), ...differences(old?.value,e.value) };
    items.push(item);
    if (status === "duplicate") { changes.duplicate++; continue; }
    if (choice === "review") { blockers.push(`${e.label}：疑似重复，需确认是不同记录或暂时跳过`); continue; }
    if (choice === "keep") { changes.kept++; continue; }
    if (choice === "skip") { changes.skipped++; continue; }
    if (reason) { blockers.push(`${e.label}：${reason}`); continue; }
    entries.set(e.key, { ...e, value: old && e.kind === "round" ? restoreRound(e.value as RoundRecord,old.value as RoundRecord,at) : structuredClone(e.value) });
    changedKeys.push(e.key); changes[old ? "replaced" : "added"]++;
  }
  // Dependencies must reference the selected historical content, not just an existing key.
  for (const key of changedKeys) {
    const e = entries.get(key)!;
    const exists = (key: string) => { if (!entries.has(key)) blockers.push(`${e.label}：依赖 ${key} 已跳过或缺失`); };
    const identity = (key: string) => {
      exists(key);
      const a = incoming.get(key)?.value as Player | RoomHead | undefined, b = entries.get(key)?.value as Player | RoomHead | undefined;
      if (a && b && a.createdAt !== b.createdAt) blockers.push(`${e.label}：依赖 ${key} 的创建信息不同，身份存在冲突`);
    };
    const exact = (key: string) => { exists(key); if (entries.has(key) && !same(entries.get(key)!.value, incoming.get(key)?.value)) blockers.push(`${e.label}：依赖 ${key} 保留了不同的云端历史版本`); };
    if (e.kind === "membership" || e.kind === "config") {
      const v = e.value as Member | Config; identity(`room:${v.roomId}`);
      if (e.kind === "membership") (v as Member).playerIds.forEach(id => identity(`player:${id}`));
      else exact(schemeKey((v as Config).scheme));
    } else if (e.kind === "room") {
      const v = e.value as RoomHead; exact(`membership:${v.id}:${v.membershipVersion}`); exact(`config:${v.id}:${v.configVersion}`);
    } else if (e.kind === "round") {
      const { round: r, reference: ref } = e.value as RoundRecord;
      identity(`room:${r.roomId}`); r.playerIds.forEach(id => identity(`player:${id}`)); exact(schemeKey(r.scheme));
      exact(`membership:${r.roomId}:${ref.membershipVersion}`); exact(`config:${r.roomId}:${ref.configVersion}`);
    }
  }
  const restoreSteps = changedKeys.reduce((sum,key) => {
    const previous = current.get(key), next = entries.get(key)!;
    return sum + (previous && next.kind === "round" ? (next.value as RoundRecord).round.revisions.length - (previous.value as RoundRecord).round.revisions.length : 0);
  },0);
  if (restoreSteps > BACKUP_LIMITS.restoreSteps) blockers.push(`本次恢复需逐步追加 ${restoreSteps} 条已有对局修订，超过单次 ${BACKUP_LIMITS.restoreSteps} 条上限；请暂时跳过部分冲突后分次恢复`);
  let after = cloud;
  if (!blockers.length) {
    try { after = assemble(entries,cloud); } catch (e) { blockers.push(e instanceof BackupError ? e.message : "最终数据未通过完整性验证"); }
  }
  const beforePoints = new Map(statistics(cloud.data.rounds, cloud.data.players.map(p => p.id)).map(s => [s.playerId,s.points]));
  const afterPoints = new Map(statistics(after.data.rounds, after.data.players.map(p => p.id)).map(s => [s.playerId,s.points]));
  const pointChanges = after.data.players.filter(p => (beforePoints.get(p.id) ?? 0) !== (afterPoints.get(p.id) ?? 0)).map(p => ({ playerId: p.id, name: p.name, before: beforePoints.get(p.id) ?? 0, after: afterPoints.get(p.id) ?? 0 }));
  const preview: ImportPreview = { revision: cloud.data.revision, items, counts, changes, blockers: [...new Set(blockers)].slice(0,100), pointChanges };
  checkBackup(new TextEncoder().encode(canonical(preview)).length <= 3*1024*1024, "导入预览", "差异信息过多，超过安全处理上限");
  return { preview, entries, after, changedKeys };
}
