import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { localDatabase } from "./local-database";
import { importFixture } from "./import-fixture";
import { inferReferences, parseBackup, roundData, type Backup } from "../src/data/backup";
import { buildImportPlan } from "../src/domain/import-plan";
import { calculate } from "../src/domain/rules";
import { statistics } from "../src/domain/store";
import { loadBackup } from "../server/backup";
import { loadDatabase, type DbClient } from "../server/database";
import { applyCommand } from "../server/commands";
import { executeCommand } from "../server/http";
import { commitImport, prepareImport } from "../server/import-service";
import { deleteRoom, previewRoomDelete, roomDeleteResult, type DeleteRoomInput } from "../server/room-management";
import { roomDeleteHandler } from "../server/room-http";

process.env.AUTH_SECRET = randomBytes(32).toString("hex");
const session = { token:randomBytes(32).toString("base64url"),csrfToken:"room-test",expiresAt:"2035-01-01T00:00:00.000Z" };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export async function transaction<T>(client: DbClient, work: () => Promise<T>) {
  await client.query("begin");
  try { const result = await work(); await client.query("commit"); return result; }
  catch (e) { await client.query("rollback"); throw e; }
}
function fixture(): Backup {
  const b = importFixture(), room = b.data.rooms[0], r = b.data.rounds[0]; b.formatVersion = 2;
  room.status = "ended"; room.endedAt = "2026-01-05T00:00:00.000Z";
  r.guardId = r.playerIds[1]; Object.assign(r,calculate(r.playerIds,r.emperorId,r.guardId,r.order,r.scheme,r.mode,1)); r.finalScores = {...r.autoScores};
  r.revisions.push({ at:"2026-01-03T01:00:00.000Z",reason:"补记奖励",previous:roundData(structuredClone(r)) });
  r.finalScores[r.emperorId] = 7; r.adjustmentReason="奖励"; r.updatedAt=r.revisions[0].at;
  const other = structuredClone(room); other.id=randomUUID(); other.name="保留房间"; other.status="active"; delete other.endedAt;
  const otherRound=structuredClone(r); otherRound.id=randomUUID(); otherRound.roomId=other.id;
  const revoked=structuredClone(r); revoked.id=randomUUID(); revoked.number=2; revoked.revokedAt="2026-01-04T00:00:00.000Z"; revoked.revokeReason="误录";
  b.data.rooms.push(other); b.data.rounds.push(revoked,otherRound); b.references=inferReferences(b.data);
  return parseBackup(b);
}
async function importBackup(client: DbClient, backup: Backup) {
  return transaction(client,async () => {
    const cloud=await loadBackup(client), expectedRevision=cloud.data.revision;
    const choices=Object.fromEntries(buildImportPlan(cloud,backup).preview.items.filter(i=>i.status==="suspected").map(i=>[i.key,"add" as const]));
    const prepared=await prepareImport(client,{backup,choices,expectedRevision},session);
    return commitImport(client,{backup,choices,expectedRevision,token:prepared.token,requestId:randomUUID()},session);
  });
}
async function seed(client: DbClient) {
  await client.query("insert into public.access_sessions(token_hash,csrf_hash,expires_at) values($1,$2,$3)",[sha(session.token),sha(session.csrfToken),session.expiresAt]);
  const backup=fixture(); await importBackup(client,backup);
  return { backup,target:backup.data.rooms.find(r=>r.status === "ended")!,other:backup.data.rooms.find(r=>r.status === "active")! };
}
async function ready(client: DbClient, roomId: string): Promise<DeleteRoomInput> {
  const p=await transaction(client,()=>previewRoomDelete(client,roomId,session));
  return {roomId,confirmedName:p.name,confirmationCode:"6",expectedRevision:p.revision,token:p.token,requestId:randomUUID()};
}
const commit=(client:DbClient,input:DeleteRoomInput)=>transaction(client,()=>deleteRoom(client,input,session));
const command=(client:DbClient,action:string,payload:Record<string,unknown>)=>transaction(client,async()=>executeCommand(client,{requestId:randomUUID(),expectedRevision:(await loadDatabase(client)).revision,command:{action,payload}}));

test("只有已结束房间可以归档/取消归档；名称编辑不改变结算、配置、历史或统计",async()=>{
  const {client,engine}=await localDatabase();
  try {
    const {target,other}=await seed(client), before=await loadBackup(client);
    assert.throws(()=>applyCommand(structuredClone(before.data),{action:"room.archive",payload:{roomId:other.id,archived:true}}),/已结束/);
    await assert.rejects(()=>previewRoomDelete(client,other.id,session),/已结束/);
    await command(client,"room.archive",{roomId:target.id,archived:true});
    await command(client,"room.rename",{roomId:target.id,name:"改名后的结束房间"});
    const archived=await loadBackup(client), room=archived.data.rooms.find(r=>r.id===target.id)!;
    assert.ok(room.archivedAt); assert.equal(room.endedAt,target.endedAt); assert.deepEqual(room.configHistory,target.configHistory);
    assert.deepEqual(archived.data.rounds,before.data.rounds);
    assert.deepEqual(statistics(archived.data.rounds,room.currentPlayerIds),statistics(before.data.rounds,room.currentPlayerIds));
    assert.equal(archived.formatVersion,2); assert.ok(parseBackup(archived).data.rooms.find(r=>r.id===target.id)!.archivedAt);
    const recovery=await localDatabase();
    try {
      await importBackup(recovery.client,archived);
      const recovered=await loadBackup(recovery.client);
      assert.deepEqual(recovered.data.rooms,archived.data.rooms);
      assert.deepEqual(recovered.data.rounds,archived.data.rounds);
      assert.deepEqual(recovered.references,archived.references);
    } finally { await recovery.engine.close(); }
    await command(client,"room.archive",{roomId:target.id,archived:false});
    assert.equal((await loadDatabase(client)).rooms.find(r=>r.id===target.id)!.archivedAt,undefined);
    await assert.rejects(()=>command(client,"room.setStatus",{roomId:target.id,status:"active"}),/不能重新开启/);
  } finally { await engine.close(); }
});

test("新格式保留归档；旧备份缺少归档信息时，即使选择恢复名称也不会取消归档",()=>{
  const cloud=fixture(), room=cloud.data.rooms.find(r=>r.status==="ended")!;
  room.archivedAt="2026-01-06T00:00:00.000Z";
  const old=structuredClone(cloud); old.formatVersion=1; const source=old.data.rooms.find(r=>r.id===room.id)!;
  delete source.archivedAt; source.name="旧备份名称";
  const plan=buildImportPlan(parseBackup(cloud),parseBackup(old),{[`room:${room.id}`]:"replace"});
  assert.deepEqual(plan.preview.blockers,[]);
  assert.equal(plan.after.data.rooms.find(r=>r.id===room.id)!.archivedAt,room.archivedAt);
  const wrong=structuredClone(cloud); wrong.data.rooms.find(r=>r.id===room.id)!.status="active";
  assert.throws(()=>parseBackup(wrong));
});

test("删除完整房间、撤销局、修订与审计副本；保留其他房间、玩家、方案并重算统计",async()=>{
  const {client,engine}=await localDatabase();
  try {
    const {backup,target,other}=await seed(client), before=await loadBackup(client);
    // Same round ID conflicts with a different room: each audit snapshot must be scoped separately.
    const conflicting=structuredClone(backup), one=conflicting.data.rounds.find(r=>r.roomId===target.id && r.number===1)!;
    one.roomId=other.id; one.number=3; conflicting.references=inferReferences(conflicting.data);
    await importBackup(client,conflicting);
    const p=await previewRoomDelete(client,target.id,session);
    assert.equal(p.counts.rounds,2); assert.equal(p.counts.revoked,1); assert.equal(p.counts.revisions,2);
    assert.equal(p.pointChanges.find(x=>x.playerId===one.emperorId)!.before,14);
    assert.equal(p.pointChanges.find(x=>x.playerId===one.emperorId)!.after,7);
    const input=await ready(client,target.id), result=await commit(client,input);
    assert.equal(result.counts.participants,10);
    const after=await loadBackup(client);
    assert.deepEqual(after.data.players,before.data.players); assert.deepEqual(after.data.schemes,before.data.schemes);
    assert.deepEqual(after.data.rooms,before.data.rooms.filter(r=>r.id!==target.id));
    assert.deepEqual(after.data.rounds,before.data.rounds.filter(r=>r.roomId!==target.id));
    assert.deepEqual(after.references.rooms[other.id],before.references.rooms[other.id]);
    const items=(await client.query("select * from public.import_items")).rows;
    for(const item of items) for(const key of ["before_data","source_data","after_data"]) {
      const value=item[key];
      assert.notEqual(value?.round?.roomId,target.id);
      if(["membership","config"].includes(item.kind)) assert.notEqual(value?.roomId,target.id);
      if(item.kind==="room") assert.notEqual(value?.id,target.id);
    }
    assert.ok(items.some(i=>i.source_data?.round?.id===one.id && i.source_data.round.roomId===other.id),"other room audit remains");
    assert.ok(items.some(i=>i.before_data?.redacted===true));
    assert.equal((await client.query("select count(*)::int n from scorekeeper_private.room_delete_context")).rows[0].n,0);
    assert.equal((await commit(client,input)).replayed,true);
    assert.deepEqual(await roomDeleteResult(client,input.requestId,session),result);
    assert.equal(await roomDeleteResult(client,input.requestId,{...session,token:"other"}),null);
    await assert.rejects(()=>commit(client,{...input,confirmedName:"different"}),/请求 ID/);
    await assert.rejects(()=>client.query("delete from public.rounds where room_id=$1",[other.id]),/authorized whole-room/);
    // A deliberate external backup import is separate from a room recycle bin.
    await importBackup(client,backup);
    assert.equal((await loadDatabase(client)).rooms.length,2);
  } finally { await engine.close(); }
});

test("名称、签名、会话、预览过期和并发版本均在删除前拒绝",async()=>{
  const {client,engine}=await localDatabase();
  try {
    const {target,other}=await seed(client), input=await ready(client,target.id);
    await assert.rejects(()=>commit(client,{...input,confirmationCode:"5"}),/数字 6/);
    await assert.rejects(()=>commit(client,{...input,confirmationCode:undefined}),/数字 6/);
    await assert.rejects(()=>commit(client,{...input,confirmedName:` ${target.name}`}),/不匹配/);
    await assert.rejects(()=>commit(client,{...input,roomId:other.id}),/不匹配/);
    await assert.rejects(()=>commit(client,{...input,token:input.token+"x"}),/凭据/);
    await assert.rejects(()=>transaction(client,()=>deleteRoom(client,input,{...session,token:"other"})),/登录会话/);
    const realNow=Date.now;
    try { const future=realNow()+16*60000; Date.now=()=>future; await assert.rejects(()=>commit(client,input),/过期/); }
    finally { Date.now=realNow; }
    await command(client,"room.rename",{roomId:target.id,name:"另一个设备改名"});
    await assert.rejects(()=>commit(client,input),/云端数据已改变/);
    assert.equal((await loadDatabase(client)).rooms.length,2);
    const updated=await ready(client,target.id);
    await client.query("update public.access_sessions set revoked_at=now() where token_hash=$1",[sha(session.token)]);
    await assert.rejects(()=>commit(client,updated),/Active session required/);
    assert.equal((await loadDatabase(client)).rooms.length,2);
  } finally { await engine.close(); }
});

test("删除中途失败完整回滚业务数据、审计清理和版本；重试同一请求成功",async()=>{
  const {client,engine}=await localDatabase();
  try {
    const {target}=await seed(client), input=await ready(client,target.id), before=await loadBackup(client);
    const audit=(await client.query("select * from public.import_items order by request_id,item_key")).rows;
    await client.query("create function public.fail_delete_test() returns trigger language plpgsql as 'begin raise exception ''forced delete failure''; end'");
    await client.query("create trigger fail_delete before insert on public.room_deletions for each row execute function public.fail_delete_test()");
    await assert.rejects(()=>commit(client,input),/forced delete failure/);
    assert.deepEqual((await loadBackup(client)).data,before.data);
    assert.deepEqual((await client.query("select * from public.import_items order by request_id,item_key")).rows,audit);
    assert.equal((await client.query("select count(*)::int n from public.room_deletions")).rows[0].n,0);
    assert.equal((await client.query("select count(*)::int n from scorekeeper_private.room_delete_context")).rows[0].n,0);
    await client.query("drop trigger fail_delete on public.room_deletions");
    await commit(client,input);
  } finally { await engine.close(); }
});

test("数据库角色权限和历史约束不因整房删除开放；空房间可删除；HTTP 未登录拒绝",async()=>{
  const {client,engine}=await localDatabase();
  try {
    const {target,other}=await seed(client);
    await assert.rejects(()=>client.query("update public.round_revisions set reason='改写'"),/immutable/);
    await assert.rejects(()=>client.query("update public.import_items set source_data='{}'::jsonb"),/immutable/);
    await client.query("set role service_role");
    try {
      await assert.rejects(()=>client.query("delete from public.rooms where id=$1",[target.id]),/permission denied/);
      await assert.rejects(()=>client.query("insert into scorekeeper_private.room_delete_context values(txid_current(),$1)",[other.id]),/permission denied/);
    } finally { await client.query("reset role"); }
    await client.query("set role anon");
    try { await assert.rejects(()=>client.query("select public.delete_ended_room($1,$2,1,$3,$4,$5)",[target.id,target.name,randomUUID(),sha("request"),sha(session.token)]),/permission denied/); }
    finally { await client.query("reset role"); }
    const empty=fixture(); empty.data.rounds=[]; empty.references.rounds={};
    await importBackup(client,empty);
    const emptyId=empty.data.rooms.find(r=>r.status==="ended")!.id;
    const input=await ready(client,emptyId);
    await client.query("set role service_role");
    try { const result=await commit(client,input); assert.equal(result.counts.rounds,0); }
    finally { await client.query("reset role"); }
    for(const kind of ["preview","commit","result"] as const) {
      const response=await roomDeleteHandler(kind)(new Request(`https://test.example/api/rooms/delete/${kind}`,{method:kind==="result"?"GET":"POST"}));
      assert.equal(response.status,401);
    }
  } finally { await engine.close(); }
});
