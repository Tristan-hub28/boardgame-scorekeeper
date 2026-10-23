import { randomUUID } from "node:crypto";
import { addPlayer, changeConfig, createRoom, getRoom, removePlayer, replacePlayers, revokeRound, saveRound } from "../src/domain/store";
import { validateScheme } from "../src/domain/rules";
import { validateDatabase } from "../src/data/validation";
import type { Database, Mode, Scheme } from "../src/domain/types";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code = "BAD_REQUEST") { super(message); }
}

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "请求数据格式无效");
  return value as Record<string, unknown>;
};
const valueString = (value: unknown, label: string, max = 200): string => {
  if (typeof value !== "string" || value.length > max) throw new ApiError(400, `${label}无效`);
  return value;
};
const trimmed = (value: unknown, label: string, max = 200): string => {
  const text = valueString(value, label, max).trim();
  if (!text) throw new ApiError(400, `请填写${label}`);
  return text;
};
const uuid = (value: unknown, label: string): string => {
  const text = valueString(value, label, 40);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text))
    throw new ApiError(400, `${label}无效`);
  return text;
};
const ids = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value) || value.length !== 5) throw new ApiError(400, `${label}必须是五名玩家`);
  return value.map((id) => uuid(id, label));
};
const mode = (value: unknown): Mode => {
  if (value !== "standard" && value !== "combined") throw new ApiError(400, "计分模式无效");
  return value;
};

function existingScheme(db: Database, raw: unknown): Scheme {
  const ref = object(raw);
  const id = uuid(ref.id, "积分方案 ID");
  const version = ref.version;
  if (!Number.isSafeInteger(version) || (version as number) < 1) throw new ApiError(400, "积分方案版本无效");
  const found = db.schemes.find((s) => s.id === id && s.version === version);
  if (!found) throw new ApiError(404, "积分方案不存在");
  return found;
}

function appendScheme(db: Database, raw: unknown): Scheme {
  const source = object(raw);
  if (!Array.isArray(source.bonuses) || source.bonuses.length !== 5 || typeof source.name !== "string" ||
      source.name !== source.name.trim() || !source.name || source.name.length > 100)
    throw new ApiError(400, "积分方案格式无效");
  const id = source.id === undefined ? randomUUID() : uuid(source.id, "积分方案 ID");
  const previous = db.schemes.filter((s) => s.id === id);
  const nextVersion = Math.max(0, ...previous.map((s) => s.version)) + 1;
  if (source.version !== undefined && source.version !== nextVersion)
    throw new ApiError(409, "积分方案版本已变化，请刷新后重试", "STALE_VERSION");
  const scheme = { ...source, id, version: nextVersion, createdAt: new Date().toISOString() } as unknown as Scheme;
  validateScheme(scheme);
  if (scheme.name.length > 100) throw new ApiError(400, "积分方案名称过长");
  db.schemes.push(scheme);
  return scheme;
}

export interface Command { action: string; payload: Record<string, unknown>; }
export function applyCommand(db: Database, command: Command): { entityId?: string } {
  const p = object(command.payload);
  let entityId: string | undefined;
  switch (command.action) {
    case "player.add":
      entityId = addPlayer(db, trimmed(p.name, "玩家昵称", 30)).id;
      break;
    case "player.rename": {
      const id = uuid(p.playerId, "玩家 ID");
      const player = db.players.find((row) => row.id === id);
      if (!player) throw new ApiError(404, "玩家不存在");
      player.name = trimmed(p.name, "玩家昵称", 30);
      entityId = id;
      break;
    }
    case "player.remove":
      entityId = uuid(p.playerId, "玩家 ID");
      removePlayer(db, entityId);
      break;
    case "player.restore": {
      entityId = uuid(p.playerId, "玩家 ID");
      const player = db.players.find((row) => row.id === entityId);
      if (!player) throw new ApiError(404, "玩家不存在");
      player.active = true;
      break;
    }
    case "scheme.add":
      entityId = appendScheme(db, p.scheme).id;
      break;
    case "room.create": {
      const scheme = existingScheme(db, p.scheme);
      entityId = createRoom(db, trimmed(p.name, "房间名称", 100), ids(p.playerIds, "上场名单"), scheme, mode(p.mode)).id;
      break;
    }
    case "room.replacePlayers":
      entityId = uuid(p.roomId, "房间 ID");
      replacePlayers(db, entityId, ids(p.playerIds, "上场名单"));
      break;
    case "room.rename": {
      const room = getRoom(db, uuid(p.roomId, "房间 ID"));
      if (room.status !== "ended") throw new ApiError(400,"请通过房间设置修改未结束房间");
      room.name = trimmed(p.name,"房间名称",100); entityId = room.id;
      break;
    }
    case "room.archive": {
      const room = getRoom(db, uuid(p.roomId, "房间 ID"));
      if (room.status !== "ended") throw new ApiError(400,"只有已结束房间可以归档或取消归档");
      if (typeof p.archived !== "boolean") throw new ApiError(400,"归档状态无效");
      if (p.archived) room.archivedAt ??= new Date().toISOString();
      else delete room.archivedAt;
      entityId = room.id;
      break;
    }
    case "room.update": {
      entityId = uuid(p.roomId, "房间 ID");
      const room = getRoom(db, entityId);
      if (room.status === "ended") throw new ApiError(400, "已结束房间不能修改设置");
      const name = trimmed(p.name, "房间名称", 100);
      const scheme = p.newScheme ? appendScheme(db, p.newScheme) : existingScheme(db, p.scheme);
      changeConfig(db, entityId, scheme, mode(p.mode));
      room.name = name;
      break;
    }
    case "room.setStatus": {
      entityId = uuid(p.roomId, "房间 ID");
      const room = getRoom(db, entityId);
      if (room.status === "ended") throw new ApiError(400, "已结束房间不能重新开启");
      if (p.status !== "active" && p.status !== "paused" && p.status !== "ended")
        throw new ApiError(400, "房间状态无效");
      room.status = p.status;
      if (p.status === "ended") room.endedAt = new Date().toISOString();
      break;
    }
    case "round.save": {
      const roomId = uuid(p.roomId, "房间 ID");
      const input = object(p.input);
      const finalScores = input.finalScores === undefined ? undefined : object(input.finalScores);
      if (finalScores && Object.values(finalScores).some((score) => typeof score !== "number"))
        throw new ApiError(400, "最终分数无效");
      entityId = saveRound(db, roomId, {
        emperorId: uuid(input.emperorId, "皇帝 ID"),
        guardId: uuid(input.guardId, "侍卫 ID"),
        order: ids(input.order, "出牌顺序"),
        finalScores: finalScores as Record<string, number> | undefined,
        adjustmentReason: valueString(input.adjustmentReason ?? "", "改分原因", 1000),
        editReason: p.roundId ? trimmed(input.editReason, "历史修改原因", 1000) : undefined,
      }, p.roundId ? uuid(p.roundId, "对局 ID") : undefined).id;
      break;
    }
    case "round.revoke":
      entityId = uuid(p.roundId, "对局 ID");
      revokeRound(db, entityId, trimmed(p.reason, "撤销原因", 1000));
      break;
    default:
      throw new ApiError(400, "未知业务操作");
  }
  validateDatabase(db);
  return { entityId };
}
