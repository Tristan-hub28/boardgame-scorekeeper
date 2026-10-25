import type { DbClient } from "./pool";
import type { Backup } from "../../src/modules/data-management/backup";
import { roundData, same } from "../../src/modules/data-management/backup";
import type { RoundData } from "../../src/domain/types";
import type { ImportReport } from "../../src/contracts/import";

export const findImportBatch = (client: DbClient, requestId: string) =>
  client.query("select request_hash,session_hash,result_data from public.import_batches where request_id=$1",[requestId]);

export const findWriteRequestId = (client: DbClient, requestId: string) =>
  client.query("select request_id from public.write_requests where request_id=$1",[requestId]);

export function saveImportBatch(client: DbClient, input: {
  requestId: string; requestHash: string; sourceHash: string; sessionHash: string;
  expectedRevision: number; committedRevision: number; report: ImportReport;
}) {
  return client.query(`insert into public.import_batches(request_id,request_hash,source_hash,session_hash,expected_revision,committed_revision,result_data)
    values($1,$2,$3,$4,$5,$6,$7)`,[input.requestId,input.requestHash,input.sourceHash,input.sessionHash,
    input.expectedRevision,input.committedRevision,input.report]);
}

export function saveImportItems(client: DbClient, requestId: string, audits: object[]) {
  return client.query(`insert into public.import_items(request_id,item_key,kind,decision,classification,before_data,source_data,after_data)
    select $1,x.item_key,x.kind,x.decision,x.classification,x.before_data,x.source_data,x.after_data
    from jsonb_to_recordset($2::jsonb) as x(item_key text,kind text,decision text,classification text,before_data jsonb,source_data jsonb,after_data jsonb)`,[requestId,JSON.stringify(audits)]);
}

export const saveImportRevision = (client: DbClient, revision: number) =>
  client.query("update public.scorekeeper_state set revision=$1,updated_at=now() where id=true",[revision]);

export const findImportResult = (client: DbClient, id: string, sessionHash: string) =>
  client.query("select result_data from public.import_batches where request_id=$1 and session_hash=$2",[id,sessionHash]);

// These table/column names are code constants, never supplied by a backup.
const tables = {
  players: "id uuid,name text,active boolean,created_at timestamptz",
  scheme_versions: "scheme_id uuid,version integer,name text,game_type text,scheme_snapshot jsonb,created_at timestamptz",
  rooms: "id uuid,name text,game_type text,status text,created_at timestamptz,ended_at timestamptz,archived_at timestamptz,current_membership_version integer,current_config_version integer",
  room_membership_versions: "room_id uuid,version integer,changed_at timestamptz,player_1_id uuid,player_2_id uuid,player_3_id uuid,player_4_id uuid,player_5_id uuid",
  room_config_versions: "room_id uuid,version integer,changed_at timestamptz,scheme_id uuid,scheme_version integer,mode text",
  rounds: "id uuid,room_id uuid,number integer,game_type text,membership_version integer,config_version integer,rule_version integer,scheme_id uuid,scheme_version integer,scheme_snapshot jsonb,mode text,emperor_id uuid,guard_id uuid,outcome text,adjustment_reason text,created_at timestamptz,updated_at timestamptz,row_version bigint",
  round_players: "round_id uuid,player_id uuid,seat_index smallint,finish_rank smallint,player_name_snapshot text,auto_score numeric,final_score numeric,round_version bigint",
  round_revisions: "round_id uuid,previous_version bigint,edited_at timestamptz,reason text,previous_rule_version integer,previous_data jsonb",
} as const;
async function insertRows(client: DbClient, table: keyof typeof tables, rows: object[]) {
  const columns = tables[table].split(",").map(c => c.split(" ")[0]).join(",");
  for (let i=0;i<rows.length;i+=250) await client.query(`insert into public.${table}(${columns})
    select ${columns} from jsonb_to_recordset($1::jsonb) as x(${tables[table]})`,[JSON.stringify(rows.slice(i,i+250))]);
}
async function flush(client: DbClient) {
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  await client.query("SET CONSTRAINTS ALL DEFERRED");
}
async function updateRound(client: DbClient, id: string, previousVersion: number,
  previous: RoundData, next: RoundData, at: string, reason: string, updatedAt: string) {
  await client.query(`insert into public.round_revisions(round_id,previous_version,edited_at,reason,previous_rule_version,previous_data)
    values($1,$2,$3,$4,$5,$6)`, [id,previousVersion,at,reason,previous.ruleVersion ?? 1,previous]);
  await client.query(`update public.rounds set emperor_id=$2,guard_id=$3,outcome=$4,
    adjustment_reason=$5,updated_at=$6,row_version=row_version+1 where id=$1`, [id,next.emperorId,next.guardId,next.outcome,next.adjustmentReason,updatedAt]);
  const players = next.playerIds.map(id => ({ player_id: id, finish_rank: next.order.indexOf(id)+1, auto_score: next.autoScores[id], final_score: next.finalScores[id] }));
  await client.query(`update public.round_players p set finish_rank=x.finish_rank,auto_score=x.auto_score,final_score=x.final_score,round_version=p.round_version+1
    from jsonb_to_recordset($2::jsonb) as x(player_id uuid,finish_rank smallint,auto_score numeric,final_score numeric)
    where p.round_id=$1 and p.player_id=x.player_id`,[id,JSON.stringify(players)]);
  // Each revision must be checked before a later revision advances the same row.
  await flush(client);
}

// Import never calls saveRound(), deletes business rows, or disables history triggers.
// The caller has validated and signed this final graph and owns the transaction.
export async function writeImport(client: DbClient, before: Backup, after: Backup): Promise<void> {
  const oldPlayers = new Map(before.data.players.map(p => [p.id,p]));
  await insertRows(client,"players",after.data.players.filter(p => !oldPlayers.has(p.id)).map(p => ({ id:p.id,name:p.name,active:p.active,created_at:p.createdAt })));
  const changedPlayers = after.data.players.filter(p => oldPlayers.has(p.id) && !same(oldPlayers.get(p.id),p));
  if (changedPlayers.length) await client.query(`update public.players p set name=x.name,active=x.active
    from jsonb_to_recordset($1::jsonb) as x(id uuid,name text,active boolean) where p.id=x.id`,[JSON.stringify(changedPlayers)]);
  const oldSchemes = new Set(before.data.schemes.map(s => `${s.id}:${s.version}`));
  await insertRows(client,"scheme_versions",after.data.schemes.filter(s => !oldSchemes.has(`${s.id}:${s.version}`))
    .map(s => ({ scheme_id:s.id,version:s.version,name:s.name,game_type:s.gameType,scheme_snapshot:s,created_at:s.createdAt })));
  const oldRooms = new Map(before.data.rooms.map(r => [r.id,r]));
  const roomRows = after.data.rooms.map(r => ({ id:r.id,name:r.name,game_type:r.gameType,status:r.status,created_at:r.createdAt,ended_at:r.endedAt ?? null,archived_at:r.archivedAt ?? null,
    current_membership_version:after.references.rooms[r.id].membershipVersion,current_config_version:after.references.rooms[r.id].configVersion }));
  await insertRows(client,"rooms",roomRows.filter(r => !oldRooms.has(r.id)));
  const members: object[] = [], configs: object[] = [];
  for (const r of after.data.rooms) {
    const old = oldRooms.get(r.id);
    r.memberships.slice(old?.memberships.length ?? 0).forEach((m,i) => members.push({ room_id:r.id,version:(old?.memberships.length ?? 0)+i+1,changed_at:m.at,
      player_1_id:m.playerIds[0],player_2_id:m.playerIds[1],player_3_id:m.playerIds[2],player_4_id:m.playerIds[3],player_5_id:m.playerIds[4] }));
    r.configHistory.slice(old?.configHistory.length ?? 0).forEach((c,i) => configs.push({ room_id:r.id,version:(old?.configHistory.length ?? 0)+i+1,changed_at:c.at,
      scheme_id:c.scheme.id,scheme_version:c.scheme.version,mode:c.mode }));
  }
  await insertRows(client,"room_membership_versions",members); await insertRows(client,"room_config_versions",configs);
  const changedRooms = roomRows.filter(row => oldRooms.has(row.id) && (!same(oldRooms.get(row.id),after.data.rooms.find(r => r.id === row.id)) || !same(before.references.rooms[row.id],after.references.rooms[row.id])));
  if (changedRooms.length) await client.query(`update public.rooms r set name=x.name,status=x.status,ended_at=x.ended_at,archived_at=x.archived_at,
    current_membership_version=x.current_membership_version,current_config_version=x.current_config_version
    from jsonb_to_recordset($1::jsonb) as x(id uuid,name text,status text,ended_at timestamptz,archived_at timestamptz,current_membership_version integer,current_config_version integer) where r.id=x.id`,[JSON.stringify(changedRooms)]);
  await flush(client);

  const oldRounds = new Map(before.data.rounds.map(r => [r.id,r]));
  const newRounds = after.data.rounds.filter(r => !oldRounds.has(r.id));
  const rounds: object[] = [], players: object[] = [], revisions: object[] = [];
  for (const r of newRounds) {
    const ref = after.references.rounds[r.id];
    rounds.push({ id:r.id,room_id:r.roomId,number:r.number,game_type:r.gameType,membership_version:ref.membershipVersion,config_version:ref.configVersion,
      rule_version:r.ruleVersion ?? 1,scheme_id:r.scheme.id,scheme_version:r.scheme.version,scheme_snapshot:r.scheme,mode:r.mode,
      emperor_id:r.emperorId,guard_id:r.guardId,outcome:r.outcome,adjustment_reason:r.adjustmentReason,created_at:r.createdAt,updated_at:r.updatedAt,row_version:ref.playerVersion });
    r.playerIds.forEach((id,i) => players.push({ round_id:r.id,player_id:id,seat_index:i+1,finish_rank:r.order.indexOf(id)+1,
      player_name_snapshot:r.playerNames[id],auto_score:r.autoScores[id],final_score:r.finalScores[id],round_version:ref.playerVersion }));
    r.revisions.forEach((h,i) => revisions.push({ round_id:r.id,previous_version:ref.previousVersions[i],edited_at:h.at,reason:h.reason,previous_rule_version:h.previous.ruleVersion ?? 1,previous_data:h.previous }));
  }
  await insertRows(client,"rounds",rounds); await insertRows(client,"round_players",players); await insertRows(client,"round_revisions",revisions);
  // Revocation advances only row_version: validate all unrevoked participant rows first.
  await flush(client);
  for (const r of after.data.rounds) {
    const old = oldRounds.get(r.id);
    if (!old || same(old,r)) continue;
    for (let i=old.revisions.length;i<r.revisions.length;i++) {
      const h = r.revisions[i];
      await updateRound(client,r.id,i,h.previous,r.revisions[i+1]?.previous ?? roundData(r),h.at,h.reason,
        i === r.revisions.length-1 ? r.updatedAt : h.at);
    }
  }
  const revoked = after.data.rounds.filter(r => r.revokedAt && !oldRounds.get(r.id)?.revokedAt).map(r => ({ id:r.id,revoked_at:r.revokedAt,revoke_reason:r.revokeReason }));
  if (revoked.length) await client.query(`update public.rounds r set revoked_at=x.revoked_at,revoke_reason=x.revoke_reason,row_version=r.row_version+1
    from jsonb_to_recordset($1::jsonb) as x(id uuid,revoked_at timestamptz,revoke_reason text) where r.id=x.id`,[JSON.stringify(revoked)]);
  await flush(client);
}
