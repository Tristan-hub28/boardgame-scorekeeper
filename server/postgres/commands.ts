import type { CommandResult } from "../../src/contracts/api";
import type { DbClient } from "./pool";

export const lockRevision = (client: DbClient) =>
  client.query("select revision from public.scorekeeper_state where id=true for update");

export const findWriteRequest = (client: DbClient, requestId: string) =>
  client.query("select request_hash, result_data from public.write_requests where request_id=$1", [requestId]);

export async function saveWriteRequest(client: DbClient, input: {
  requestId: string; requestHash: string; action: string; expectedRevision: number;
  committedRevision: number; response: CommandResult;
}): Promise<void> {
  await client.query("update public.scorekeeper_state set revision=$1, updated_at=now() where id=true", [input.committedRevision]);
  await client.query(
    `insert into public.write_requests
     (request_id, request_hash, action, expected_revision, committed_revision, result_data)
     values($1,$2,$3,$4,$5,$6)`,
    [input.requestId, input.requestHash, input.action, input.expectedRevision, input.committedRevision, input.response],
  );
}
