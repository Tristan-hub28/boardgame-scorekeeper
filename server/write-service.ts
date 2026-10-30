import { createHash } from "node:crypto";
import { ApiError } from "./errors";
import { applyCommand } from "./commands";
import type { Command, CommandResult } from "../src/contracts/api";
import type { DbClient } from "./postgres/pool";
import { loadDatabase, saveChanges } from "./postgres/scorekeeper";
import { lockRevision, findWriteRequest, saveWriteRequest } from "./postgres/commands";
import { applyGoujiCommand } from "./gouji-service";
import { applyGuandanCommand } from "./guandan-service";
import { applyDoudizhuCommand } from "./doudizhu-service";

export interface WriteCommandRequest { requestId: string; expectedRevision: number; command: Command; actorId?: string; }

// The HTTP handler owns BEGIN/COMMIT and rechecks the session under the same lock.
export async function executeCommand(client: DbClient, input: WriteCommandRequest): Promise<CommandResult> {
  const { requestId, expectedRevision, command, actorId } = input;
  const requestHash = createHash("sha256").update(JSON.stringify({ expectedRevision, ...command })).digest("hex");
  const state = await lockRevision(client);
  const currentRevision = Number(state.rows[0].revision);
  const previous = await findWriteRequest(client, requestId);
  if (previous.rows.length) {
    if (previous.rows[0].request_hash !== requestHash)
      throw new ApiError(409, "请求 ID 已被用于另一项操作", "REQUEST_ID_REUSED");
    return { ...previous.rows[0].result_data, replayed: true };
  }
  if (expectedRevision !== currentRevision)
    throw new ApiError(409, "数据已在其他设备更新，请刷新最新数据后重试", "STALE_VERSION");
  let output: { entityId?: string };
  if (command.action.startsWith("gouji.")) {
    output = await applyGoujiCommand(client, command);
  } else if (command.action.startsWith("guandan.")) {
    output = await applyGuandanCommand(client, command);
  } else if (command.action.startsWith("doudizhu.")) {
    output = await applyDoudizhuCommand(client, command, actorId);
  } else {
    const before = await loadDatabase(client);
    const after = structuredClone(before);
    output = applyCommand(after, command);
    if (command.action === "player.remove" && typeof command.payload.playerId === "string") {
      const playerId = command.payload.playerId;
      const activeGouji = await client.query(
        `select exists(select 1 from public.gouji_lineup_players p
          join public.gouji_room_configs c on c.room_id=p.room_id and c.current_lineup_version=p.version
          join public.rooms r on r.id=p.room_id
          where p.player_id=$1 and r.status <> 'ended') as used`, [playerId]);
      if (activeGouji.rows[0].used) throw new ApiError(400, "请先在未结束的够级房间中换下此玩家");
      const goujiUsed = await client.query(
        `select exists(select 1 from public.gouji_lineup_players where player_id=$1)
          or exists(select 1 from public.gouji_round_players where player_id=$1) as used`, [playerId]);
      if (goujiUsed.rows[0].used && !after.players.some(p => p.id === playerId)) {
        const previous = before.players.find(p => p.id === playerId);
        if (previous) after.players.push({ ...previous, active: false });
      }
      const guandanUsed = await client.query(
        "select exists(select 1 from public.guandan_room_configs c join public.rooms r on r.id=c.room_id where c.lineup ? $1 and r.status<>'ended') as active, exists(select 1 from public.guandan_room_configs where lineup ? $1) as used", [playerId]);
      if (guandanUsed.rows[0].active) throw new ApiError(400, "请先结束包含此玩家的掼蛋房间");
      if (guandanUsed.rows[0].used && !after.players.some(p => p.id === playerId)) {
        const previous = before.players.find(p => p.id === playerId);
        if (previous) after.players.push({ ...previous, active: false });
      }
      const doudizhuUsed = await client.query(
        "select exists(select 1 from public.doudizhu_room_configs c join public.rooms r on r.id=c.room_id where c.players ? $1 and r.status<>'ended') as active, exists(select 1 from public.doudizhu_memberships where players ? $1) or exists(select 1 from public.doudizhu_rounds where input->'players' ? $1) as used", [playerId]);
      if (doudizhuUsed.rows[0].active) throw new ApiError(400, "请先在未结束的斗地主房间中换下此玩家");
      if (doudizhuUsed.rows[0].used && !after.players.some(p => p.id === playerId)) {
        const previous = before.players.find(p => p.id === playerId);
        if (previous) after.players.push({ ...previous, active: false });
      }
    }
    await saveChanges(client, before, after);
  }
  const committedRevision = currentRevision + 1;
  const response = { revision: committedRevision, ...output };
  await saveWriteRequest(client, { requestId, requestHash, action: command.action,
    expectedRevision, committedRevision, response });
  return response;
}
