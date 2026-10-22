import { assertFive, calculate, CURRENT_RULE_VERSION, roundPoints, validateScheme } from "./rules";
import type {
  Database,
  Mode,
  Player,
  Room,
  Round,
  RoundData,
  Scheme,
  Stats,
} from "./types";
export const emptyDatabase = (): Database => ({
  schemaVersion: 1,
  revision: 0,
  players: [],
  rooms: [],
  rounds: [],
  schemes: [],
});
export const now = () => new Date().toISOString();
export const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
export function addPlayer(db: Database, name: string): Player {
  name = name.trim();
  if (!name || name.length > 30) throw new Error("昵称应为 1–30 个字符");
  const player = { id: uid(), name, active: true, createdAt: now() };
  db.players.push(player);
  return player;
}
export function isUsed(db: Database, id: string) {
  return db.rooms.some((r) =>
    r.memberships.some((m) => m.playerIds.includes(id)),
  );
}
export function removePlayer(db: Database, id: string) {
  const p = db.players.find((p) => p.id === id);
  if (!p) throw new Error("玩家不存在");
  if (
    db.rooms.some(
      (r) => r.status !== "ended" && r.currentPlayerIds.includes(id),
    )
  )
    throw new Error("请先在未结束的房间中换下此玩家");
  if (isUsed(db, id)) p.active = false;
  else db.players = db.players.filter((p) => p.id !== id);
}
function checkPlayers(db: Database, ids: string[]) {
  assertFive(ids);
  if (ids.some((id) => !db.players.some((p) => p.id === id && p.active)))
    throw new Error("请选择五位可用玩家");
}
export function createRoom(
  db: Database,
  name: string,
  ids: string[],
  scheme: Scheme,
  mode: Mode,
): Room {
  checkPlayers(db, ids);
  validateScheme(scheme);
  if (!name.trim()) throw new Error("请填写房间名称");
  const at = now();
  const room: Room = {
    id: uid(),
    name: name.trim(),
    gameType: "baohuang",
    status: "active",
    createdAt: at,
    currentPlayerIds: [...ids],
    memberships: [{ at, playerIds: [...ids] }],
    scheme: structuredClone(scheme),
    mode,
    configHistory: [{ at, scheme: structuredClone(scheme), mode }],
  };
  db.rooms.push(room);
  return room;
}
export function replacePlayers(db: Database, roomId: string, ids: string[]) {
  checkPlayers(db, ids);
  const room = getRoom(db, roomId);
  if (room.status === "ended") throw new Error("已结束房间不能换人");
  room.currentPlayerIds = [...ids];
  room.memberships.push({ at: now(), playerIds: [...ids] });
}
export function getRoom(db: Database, id: string) {
  const room = db.rooms.find((r) => r.id === id);
  if (!room) throw new Error("房间不存在");
  return room;
}
export function changeConfig(
  db: Database,
  id: string,
  scheme: Scheme,
  mode: Mode,
) {
  const room = getRoom(db, id);
  if (room.status === "ended") throw new Error("已结束房间不能切换方案");
  validateScheme(scheme);
  room.scheme = structuredClone(scheme);
  room.mode = mode;
  room.configHistory.push({ at: now(), scheme: structuredClone(scheme), mode });
}
export interface RoundInput {
  emperorId: string;
  guardId: string;
  order: string[];
  finalScores?: Record<string, number>;
  adjustmentReason: string;
  editReason?: string;
}
export function saveRound(
  db: Database,
  roomId: string,
  input: RoundInput,
  editId?: string,
): Round {
  const room = getRoom(db, roomId);
  const old = editId
    ? db.rounds.find((r) => r.id === editId && r.roomId === roomId)
    : undefined;
  if (editId && !old) throw new Error("对局不存在");
  if (old?.revokedAt) throw new Error("已撤销对局不能修改");
  if (!old && room.status !== "active")
    throw new Error("只有进行中的房间可以新增对局");
  if (old && !input.editReason?.trim()) throw new Error("请填写历史修改原因");
  const playerIds = old?.playerIds ?? room.currentPlayerIds;
  const scheme = structuredClone(old?.scheme ?? room.scheme);
  const mode = old?.mode ?? room.mode;
  const ruleVersion = old ? (old.ruleVersion ?? 1) : CURRENT_RULE_VERSION;
  const { outcome, autoScores } = calculate(
    playerIds,
    input.emperorId,
    input.guardId,
    input.order,
    scheme,
    mode,
    ruleVersion,
  );
  const finalScores = input.finalScores ?? autoScores;
  if (
    Object.keys(finalScores).length !== 5 ||
    playerIds.some(
      (id) =>
        typeof finalScores[id] !== "number" ||
        !Number.isFinite(finalScores[id]) ||
        Math.abs(finalScores[id]) > 10000000000000,
    )
  )
    throw new Error("请为五名玩家填写有效的最终分数");
  if (
    playerIds.some((id) => finalScores[id] !== autoScores[id]) &&
    !input.adjustmentReason.trim()
  )
    throw new Error("手动改分必须填写原因");
  const data: RoundData = {
    ruleVersion,
    playerIds: [...playerIds],
    playerNames:
      old?.playerNames ??
      Object.fromEntries(
        playerIds.map((id) => [id, db.players.find((p) => p.id === id)!.name]),
      ),
    emperorId: input.emperorId,
    guardId: input.guardId,
    order: [...input.order],
    outcome,
    scheme,
    mode,
    autoScores,
    finalScores: Object.fromEntries(
      playerIds.map((id) => [id, roundPoints(finalScores[id])]),
    ),
    adjustmentReason: input.adjustmentReason.trim(),
  };
  if (old) {
    const {
      id: _id,
      roomId: _room,
      gameType: _game,
      number: _num,
      createdAt: _at,
      updatedAt: _up,
      revisions: _rev,
      revokedAt: _ra,
      revokeReason: _rr,
      ...previous
    } = old;
    old.revisions.push({
      at: now(),
      reason: input.editReason!.trim(),
      previous: structuredClone(previous),
    });
    Object.assign(old, data, { updatedAt: now() });
    return old;
  }
  const round: Round = {
    ...data,
    id: uid(),
    roomId,
    gameType: room.gameType,
    number:
      Math.max(
        0,
        ...db.rounds.filter((r) => r.roomId === roomId).map((r) => r.number),
      ) + 1,
    createdAt: now(),
    updatedAt: now(),
    revisions: [],
  };
  db.rounds.push(round);
  return round;
}
export function revokeRound(db: Database, id: string, reason: string) {
  const round = db.rounds.find((r) => r.id === id);
  if (!round || round.revokedAt) throw new Error("对局不存在或已撤销");
  if (!reason.trim()) throw new Error("请填写撤销原因");
  round.revokedAt = now();
  round.revokeReason = reason.trim();
}
export function statistics(rounds: Round[], ids: string[]): Stats[] {
  return [...new Set(ids)]
    .map((playerId) => {
      const s: Stats = {
        playerId,
        played: 0,
        points: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        winRate: 0,
      };
      for (const r of rounds) {
        if (r.revokedAt || !r.playerIds.includes(playerId)) continue;
        s.played++;
        s.points = roundPoints(s.points + r.finalScores[playerId]);
        if (r.outcome === "draw") s.draws++;
        else if (
          (r.emperorId === playerId || r.guardId === playerId) ===
          (r.outcome === "royal")
        )
          s.wins++;
        else s.losses++;
      }
      s.winRate = s.played ? Math.round((s.wins / s.played) * 100) : 0;
      return s;
    })
    .sort((a, b) => b.points - a.points || b.wins - a.wins);
}
