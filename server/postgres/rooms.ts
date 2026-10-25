import type { DbClient } from "./pool";

export const findRoomDeletionResult = (client: DbClient, requestId: string, sessionHash: string) =>
  client.query("select result_data from public.room_deletions where request_id=$1 and session_hash=$2",[requestId,sessionHash]);

export const findRoomDeletion = (client: DbClient, requestId: string) =>
  client.query("select request_hash,session_hash,result_data from public.room_deletions where request_id=$1",[requestId]);

// Only these two fixed tables are eligible for cross-operation request ID checks.
export const findOtherRequest = (client: DbClient, table: "write_requests" | "import_batches", requestId: string) =>
  client.query(`select request_id from public.${table} where request_id=$1`,[requestId]);

export const executeRoomDeletion = (client: DbClient, input: {
  roomId: string; confirmedName: string; expectedRevision: number; requestId: string;
  requestHash: string; sessionHash: string;
}) => client.query("select public.delete_ended_room($1,$2,$3,$4,$5,$6) as result",
  [input.roomId,input.confirmedName,input.expectedRevision,input.requestId,input.requestHash,input.sessionHash]);
