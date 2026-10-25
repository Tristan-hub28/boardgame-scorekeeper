import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { rawAuthSecret } from "./config";
import { findRoomDeletionResult, findRoomDeletion, findOtherRequest, executeRoomDeletion } from "./postgres/rooms";
import { lockRevision } from "./postgres/commands";
import { setDestructiveWriteLimits } from "./postgres/transaction";
import type { Session } from "./auth";
import { ApiError } from "./errors";
import { loadDatabase } from "./postgres/scorekeeper";
import type { DbClient } from "./postgres/pool";
import { canonical, isUuid, object } from "../src/shared/validation";
import { statistics } from "../src/domain/store";

import type { DeleteRoomInput, DeleteRoomReport, DeleteRoomPreview } from "../src/contracts/rooms";
export type { DeleteRoomInput, DeleteRoomReport, DeleteRoomPreview } from "../src/contracts/rooms";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function mac(raw: string) {
  const secret = rawAuthSecret();
  if (!secret || !/^[0-9a-f]{64,}$/i.test(secret) || secret.length % 2) throw new Error("AUTH_SECRET is invalid");
  return createHmac("sha256",Buffer.from(secret,"hex")).update(`room-delete-v1:${raw}`).digest("hex");
}
function verify(token: string, session: Session): { roomId: string; name: string; revision: number; expiresAt: string } {
  const [raw,sig,...extra] = token.split(".");
  if (extra.length || !sig || !/^[0-9a-f]{64}$/.test(sig) || !timingSafeEqual(Buffer.from(sig,"hex"),Buffer.from(mac(raw),"hex")))
    throw new ApiError(400,"删除确认凭据无效，请重新预览");
  let data;
  try { data = JSON.parse(Buffer.from(raw,"base64url").toString("utf8")); } catch { throw new ApiError(400,"删除确认凭据无效"); }
  if (data.sessionHash !== hash(session.token)) throw new ApiError(403,"删除确认不属于当前登录会话");
  return data;
}
export async function previewRoomDelete(client: DbClient, roomId: string, session: Session): Promise<DeleteRoomPreview> {
  if (!isUuid(roomId)) throw new ApiError(400,"房间 ID 无效");
  const db = await loadDatabase(client), room = db.rooms.find(r => r.id === roomId);
  if (!room) throw new ApiError(404,"房间不存在或已永久删除");
  if (room.status !== "ended") throw new ApiError(400,"只有已结束房间可以永久删除");
  const rounds = db.rounds.filter(r => r.roomId === roomId), ids = [...new Set(rounds.flatMap(r => r.playerIds))];
  const before = statistics(db.rounds,ids), after = statistics(db.rounds.filter(r => r.roomId !== roomId),ids);
  const expiresAt = new Date(Date.now()+15*60*1000).toISOString();
  const raw = Buffer.from(JSON.stringify({ roomId,name: room.name,revision: db.revision,expiresAt,sessionHash: hash(session.token) })).toString("base64url");
  return { roomId,name: room.name,revision: db.revision,expiresAt,token: `${raw}.${mac(raw)}`,players: ids.length,
    counts: { rounds: rounds.length,revoked: rounds.filter(r => r.revokedAt).length,memberships: room.memberships.length,
      configs: room.configHistory.length,revisions: rounds.reduce((n,r) => n+r.revisions.length,0),participants: rounds.length*5 },
    pointChanges: before.map(b => { const a = after.find(a => a.playerId === b.playerId)!;
      return { playerId:b.playerId,name:db.players.find(p => p.id === b.playerId)!.name,before:b.points,after:a.points,playedBefore:b.played,playedAfter:a.played }; }) };
}
export async function roomDeleteResult(client: DbClient, requestId: string, session: Session): Promise<DeleteRoomReport | null> {
  if (!isUuid(requestId)) throw new ApiError(400,"请求 ID 无效");
  const rows = await findRoomDeletionResult(client,requestId,hash(session.token));
  return rows.rows[0]?.result_data ?? null;
}
export async function deleteRoom(client: DbClient, raw: unknown, session: Session): Promise<DeleteRoomReport> {
  const input = object(raw,"删除请求",["roomId","confirmedName","confirmationCode","expectedRevision","requestId","token"]) as unknown as DeleteRoomInput;
  if (!isUuid(input.roomId) || !isUuid(input.requestId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 ||
    typeof input.confirmedName !== "string" || input.confirmedName.length > 100 || typeof input.token !== "string" || input.token.length > 4096)
    throw new ApiError(400,"删除请求无效");
  if (input.confirmationCode !== undefined && input.confirmationCode !== "6")
    throw new ApiError(400,"请输入数字 6 确认永久删除");
  const confirmation = verify(input.token,session), requestHash = hash(canonical(input));
  await setDestructiveWriteLimits(client);
  const state = await lockRevision(client);
  const prior = await findRoomDeletion(client,input.requestId);
  if (prior.rows.length) {
    if (prior.rows[0].request_hash !== requestHash || prior.rows[0].session_hash !== hash(session.token)) throw new ApiError(409,"请求 ID 已用于其他操作","REQUEST_ID_REUSED");
    return { ...prior.rows[0].result_data,replayed: true };
  }
  // Old pending requests may replay a committed result, but no new deletion
  // may execute without the current confirmation code.
  if (input.confirmationCode !== "6") throw new ApiError(400,"请输入数字 6 确认永久删除");
  if (Date.parse(confirmation.expiresAt) <= Date.now()) throw new ApiError(409,"删除预览已过期，请重新确认","STALE_VERSION");
  if (Number(state.rows[0].revision) !== input.expectedRevision) throw new ApiError(409,"云端数据已改变，请重新预览并确认删除","STALE_VERSION");
  if (confirmation.roomId !== input.roomId || confirmation.revision !== input.expectedRevision || confirmation.name !== input.confirmedName)
    throw new ApiError(400,"房间名称或删除确认不匹配，请重新预览");
  for (const table of ["write_requests","import_batches"] as const) {
    if ((await findOtherRequest(client,table,input.requestId)).rows.length)
      throw new ApiError(409,"请求 ID 已用于其他操作","REQUEST_ID_REUSED");
  }
  const result = await executeRoomDeletion(client,{ roomId:input.roomId,confirmedName:input.confirmedName,
    expectedRevision:input.expectedRevision,requestId:input.requestId,requestHash,sessionHash:hash(session.token) });
  return result.rows[0].result;
}
