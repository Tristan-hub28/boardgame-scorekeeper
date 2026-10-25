import { createHash } from "node:crypto";
import { ApiError } from "./errors";
import { applyCommand } from "./commands";
import type { Command, CommandResult } from "../src/contracts/api";
import type { DbClient } from "./postgres/pool";
import { loadDatabase, saveChanges } from "./postgres/scorekeeper";
import { lockRevision, findWriteRequest, saveWriteRequest } from "./postgres/commands";

export interface WriteCommandRequest { requestId: string; expectedRevision: number; command: Command; }

// The HTTP handler owns BEGIN/COMMIT and rechecks the session under the same lock.
export async function executeCommand(client: DbClient, input: WriteCommandRequest): Promise<CommandResult> {
  const { requestId, expectedRevision, command } = input;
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
  const before = await loadDatabase(client);
  const after = structuredClone(before);
  const output = applyCommand(after, command);
  await saveChanges(client, before, after);
  const committedRevision = currentRevision + 1;
  const response = { revision: committedRevision, ...output };
  await saveWriteRequest(client, { requestId, requestHash, action: command.action,
    expectedRevision, committedRevision, response });
  return response;
}
