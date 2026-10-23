import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { importFixture } from "./import-fixture";
import { localDatabase } from "./local-database";
import { canonical, inferReferences, parseBackup, roundData, type Backup } from "../src/data/backup";
import { buildImportPlan } from "../src/domain/import-plan";
import { loadBackup } from "../server/backup";
import { commitImport, importResult, prepareImport, previewImport, type CommitImportRequest } from "../server/import-service";
import { executeCommand } from "../server/http";
import { readImportRequest, importHandler, IMPORT_REQUEST_LIMIT } from "../server/import-http";
import type { DbClient } from "../server/database";
import { calculate } from "../src/domain/rules";
import { statistics } from "../src/domain/store";
import type { ImportChoices } from "../src/domain/import-plan";

process.env.AUTH_SECRET = randomBytes(32).toString("hex");
const session = { token: "import-test-session", csrfToken: "test", expiresAt: "2030-01-01T00:00:00.000Z" };
async function tx<T>(client: DbClient, work: () => Promise<T>) {
  await client.query("BEGIN");
  try { const result = await work(); await client.query("COMMIT"); return result; }
  catch (e) { await client.query("ROLLBACK"); throw e; }
}
async function prepare(client: DbClient, backup: unknown, choices: ImportChoices = {}): Promise<CommitImportRequest> {
  return tx(client,async () => {
    const expectedRevision = (await loadBackup(client)).data.revision;
    const prepared = await prepareImport(client,{ backup, choices, expectedRevision },session);
    return { backup, choices, expectedRevision, token: prepared.token, requestId: randomUUID() };
  });
}
const commit = (client: DbClient, input: CommitImportRequest) => tx(client,() => commitImport(client,input,session));

test("备份格式：兼容 V0.2，旧规则不改判；拒绝版本、关联、ID、重复、分数与注入损坏", () => {
  const b = importFixture();
  const legacy = structuredClone(b.data); delete legacy.rounds[0].ruleVersion;
  assert.equal(parseBackup(legacy).data.rounds[0].outcome,"draw");
  assert.equal(parseBackup(legacy).data.rounds[0].ruleVersion,1);
  const corruptions: ((b: Backup) => void)[] = [
    b => { b.formatVersion = 9 as 1; }, b => { b.data.schemaVersion = 9 as 1; },
    b => { b.data.players[0].createdAt = "2026-02-30T00:00:00.000Z"; },
    b => { b.data.players[0].id = "not-a-uuid"; }, b => { b.data.players.push(b.data.players[0]); },
    b => { b.data.players.pop(); }, b => { b.data.rounds[0].order[0] = b.data.rounds[0].order[1]; },
    b => { b.data.rounds[0].autoScores[b.data.rounds[0].playerIds[0]] = 100; },
    b => { b.data.rounds[0].finalScores[b.data.rounds[0].playerIds[0]] = 0.001; },
    b => { b.data.rounds[0].ruleVersion = 2; }, b => { b.data.schemes = []; },
    b => { b.references.rounds[b.data.rounds[0].id].membershipVersion = 99; },
    b => { (b as unknown as Record<string,unknown>).admin = true; },
  ];
  for (const corrupt of corruptions) { const bad = structuredClone(b); corrupt(bad); assert.throws(() => parseBackup(bad)); }
  assert.throws(() => parseBackup(JSON.parse('{"__proto__":{"admin":true}}')),/不允许/);
  let nested: unknown = {}; for (let i=0;i<30;i++) nested = { next: nested };
  assert.throws(() => parseBackup(nested),/嵌套/);
  const duplicateJson = JSON.parse(JSON.stringify(b)); duplicateJson.data.rounds.push(duplicateJson.data.rounds[0]);
  assert.throws(() => parseBackup(duplicateJson),/重复/);
  assert.equal(canonical(parseBackup(b).data),canonical(b.data));
});

test("旧备份版本引用不明确时阻止，完整引用可区分重复配置", () => {
  const b = importFixture(), room = b.data.rooms[0], round = b.data.rounds[0];
  room.configHistory[0].at = round.createdAt;
  room.configHistory.push(structuredClone(room.configHistory[0]));
  b.references.rooms[room.id].configVersion = 2;
  assert.doesNotThrow(() => parseBackup(b));
  assert.throws(() => parseBackup(b.data),/无法唯一确定/);
});

test("重复分类：同名玩家不合并，不同 ID 的疑似对局须确认，同房间局号冲突阻止", () => {
  const cloud = importFixture(), source = structuredClone(cloud), r = source.data.rounds[0];
  const oldId = r.id; r.id = randomUUID(); r.number = 2;
  source.references.rounds[r.id] = source.references.rounds[oldId]; delete source.references.rounds[oldId];
  let plan = buildImportPlan(cloud,parseBackup(source));
  assert.equal(plan.preview.counts.suspected,1); assert.match(plan.preview.blockers[0],/疑似重复/);
  plan = buildImportPlan(cloud,source,{ [`round:${r.id}`]: "add" });
  assert.deepEqual(plan.preview.blockers,[]); assert.equal(plan.after.data.rounds.length,2);
  r.number = 1;
  assert.match(buildImportPlan(cloud,source,{ [`round:${r.id}`]: "add" }).preview.blockers.join(""),/重复/);
  const sameName = structuredClone(cloud.data.players[0]); sameName.id = randomUUID(); sameName.createdAt = "2026-01-05T00:00:00.000Z";
  const names = structuredClone(cloud); names.data.players.push(sameName);
  const namePlan = buildImportPlan(cloud,parseBackup(names));
  assert.equal(namePlan.preview.counts.new,1); assert.equal(namePlan.after.data.players.length,6);
});

test("冲突默认保留云端；不可变方案不能覆盖，跳过依赖不能产生错误成绩", () => {
  const cloud = importFixture(), source = structuredClone(cloud);
  const differentTime = structuredClone(cloud); differentTime.data.rounds[0].updatedAt = "2026-01-03T01:00:00.000Z";
  assert.equal(buildImportPlan(cloud,parseBackup(differentTime)).preview.counts.conflict,1);
  source.data.players[0].name = "备份新昵称";
  const plan = buildImportPlan(cloud,source);
  assert.equal(plan.preview.counts.conflict,1); assert.equal(plan.preview.changes.kept,1);
  assert.deepEqual(plan.after.data.players,cloud.data.players);
  assert.equal(buildImportPlan(cloud,source,{ [`player:${source.data.players[0].id}`]: "skip" }).preview.changes.skipped,1);
  const replacement = buildImportPlan(cloud,source,{ [`player:${source.data.players[0].id}`]: "replace" });
  assert.equal(replacement.after.data.players[0].name,"备份新昵称");
  const scheme = source.data.schemes[0]; scheme.base.draw.emperor = 10;
  source.data.rooms[0].scheme = scheme; source.data.rooms[0].configHistory[0].scheme = scheme;
  source.data.rounds[0].scheme = scheme;
  const r = source.data.rounds[0]; Object.assign(r,calculate(r.playerIds,r.emperorId,r.guardId,r.order,scheme,r.mode,1)); r.finalScores = { ...r.autoScores };
  const parsed = parseBackup(source);
  assert.ok(buildImportPlan(cloud,parsed,{ [`scheme:${scheme.id}:${scheme.version}`]: "replace" }).preview.blockers.length);
  const newRound = structuredClone(r); newRound.id = randomUUID(); newRound.number = 2; parsed.data.rounds.push(newRound); parsed.references.rounds[newRound.id] = { ...parsed.references.rounds[r.id] };
  const blocked = buildImportPlan(cloud,parsed,{ [`round:${newRound.id}`]: "add" });
  assert.match(blocked.preview.blockers.join(""),/不同的云端历史版本/);
});

test("关联 ID 的创建信息冲突不能借保留云端绕过；已有对局修订恢复有单次上限", () => {
  const cloud = importFixture(), source = structuredClone(cloud), r = source.data.rounds[0];
  const oldId = r.id; r.id = randomUUID(); r.number = 2;
  source.references.rounds[r.id] = source.references.rounds[oldId]; delete source.references.rounds[oldId];
  source.data.players[0].createdAt = "2025-01-01T00:00:00.000Z";
  assert.match(buildImportPlan(cloud,parseBackup(source),{ [`round:${r.id}`]: "add" }).preview.blockers.join(""),/身份存在冲突/);
  source.data.players = structuredClone(cloud.data.players); source.data.rooms[0].createdAt = "2025-01-01T00:00:00.000Z";
  assert.match(buildImportPlan(cloud,parseBackup(source),{ [`round:${r.id}`]: "add" }).preview.blockers.join(""),/身份存在冲突/);
  const extended = structuredClone(cloud), round = extended.data.rounds[0];
  for (let i=0;i<21;i++) round.revisions.push({ at: round.updatedAt, reason: "历史修订", previous: roundData(structuredClone(round)) });
  extended.references = inferReferences(extended.data);
  assert.match(buildImportPlan(cloud,parseBackup(extended),{ [`round:${round.id}`]: "replace" }).preview.blockers.join(""),/单次 20 条上限/);
});

test("空库导入、重复文件和重试不重复计分；导出恢复保持完整关联", async () => {
  const { client,engine } = await localDatabase();
  try {
    const source = importFixture();
    const before = await loadBackup(client);
    const preview = await previewImport(client,{ backup: source, choices: {}, expectedRevision: 0 });
    assert.equal(preview.changes.added,10); assert.deepEqual((await loadBackup(client)).data,before.data);
    const input = await prepare(client,source);
    const first = await commit(client,input);
    assert.equal(first.revision,1);
    const loaded = await loadBackup(client);
    assert.deepEqual(loaded.data,{ ...source.data, revision: 1 }); assert.deepEqual(loaded.references,source.references);
    assert.equal(loaded.data.rounds[0].outcome,"draw");
    const retried = await commit(client,input); assert.equal(retried.replayed,true);
    await assert.rejects(() => commit(client,{ ...input,choices: { [`round:${source.data.rounds[0].id}`]: "skip" } }),/请求 ID/);
    assert.equal((await importResult(client,input.requestId,session))!.requestId,input.requestId);
    assert.equal(await importResult(client,input.requestId,{ ...session,token: "another-session" }),null);
    const second = await commit(client,await prepare(client,source));
    assert.equal(second.changes.duplicate,10); assert.equal(second.changes.added,0); assert.equal(second.revision,1);
    assert.deepEqual((await loadBackup(client)).data,loaded.data);
    assert.equal((await client.query("select count(*)::int as n from public.import_batches")).rows[0].n,2);
    // The old raw Database export is independently accepted by the server, too.
    const legacy = structuredClone(source.data); delete legacy.rounds[0].ruleVersion;
    assert.equal((await commit(client,await prepare(client,legacy))).changes.duplicate,10);
    await assert.rejects(() => client.query("delete from public.import_batches"),/immutable/);
  } finally { await engine.close(); }
});

test("恢复较早的当前名单/配置引用后，普通房间操作与新增对局不误选末尾版本", async () => {
  const { client,engine } = await localDatabase();
  try {
    const source = importFixture(), room = source.data.rooms[0];
    room.memberships.push({ at: "2026-01-04T00:00:00.000Z", playerIds: [...room.currentPlayerIds].reverse() });
    room.configHistory.push({ at: "2026-01-04T00:00:00.000Z", scheme: structuredClone(room.scheme), mode: "combined" });
    await commit(client,await prepare(client,source));
    await tx(client,() => executeCommand(client,{ requestId: randomUUID(),expectedRevision: 1,
      command: { action: "room.setStatus",payload: { roomId: room.id,status: "paused" } } }));
    let restored = await loadBackup(client);
    assert.deepEqual(restored.references.rooms[room.id],{ membershipVersion: 1,configVersion: 1 });
    await tx(client,() => executeCommand(client,{ requestId: randomUUID(),expectedRevision: 2,
      command: { action: "room.setStatus",payload: { roomId: room.id,status: "active" } } }));
    const created = await tx(client,() => executeCommand(client,{ requestId: randomUUID(),expectedRevision: 3,
      command: { action: "round.save",payload: { roomId: room.id,input: { emperorId: room.currentPlayerIds[0],guardId: room.currentPlayerIds[1],order: room.currentPlayerIds,adjustmentReason: "" } } } }));
    restored = await loadBackup(client);
    assert.equal(restored.references.rounds[created.entityId!].membershipVersion,1);
    assert.equal(restored.references.rounds[created.entityId!].configVersion,1);
    assert.equal(restored.data.rounds.find(r => r.id === created.entityId)!.mode,"standard");
  } finally { await engine.close(); }
});

test("已有对局可追加兼容的多次历史修订再撤销，不覆盖原始修订", async () => {
  const { client,engine } = await localDatabase();
  try {
    const source = importFixture(), r = source.data.rounds[0];
    await commit(client,await prepare(client,source));
    for (let i=1;i<=2;i++) {
      const at = `2026-01-03T0${i}:00:00.000Z`;
      r.revisions.push({ at,reason: `调整 ${i}`,previous: roundData(structuredClone(r)) });
      r.finalScores[r.playerIds[0]] = i; r.adjustmentReason = `奖励 ${i}`; r.updatedAt = at;
    }
    r.revokedAt = "2026-01-03T03:00:00.000Z"; r.revokeReason = "备份中已撤销";
    source.references = inferReferences(source.data);
    await commit(client,await prepare(client,source,{ [`round:${r.id}`]: "replace" }));
    const restored = await loadBackup(client);
    assert.deepEqual(restored.data.rounds[0],r); assert.deepEqual(restored.references,source.references);
    assert.equal(statistics(restored.data.rounds,r.playerIds)[0].played,0);
    assert.equal((await commit(client,await prepare(client,source))).changes.duplicate,10);
  } finally { await engine.close(); }
});

test("恢复缺失房间：保留原 ID、旧名单配置、修订、手动分和撤销状态", async () => {
  const { client,engine } = await localDatabase();
  try {
    const source = importFixture(), room = source.data.rooms[0], r = source.data.rounds[0];
    r.revisions.push({ at: "2026-01-03T01:00:00.000Z", reason: "补记奖励", previous: roundData(structuredClone(r)) });
    r.finalScores[r.playerIds[0]] = 7; r.adjustmentReason = "奖励七分"; r.updatedAt = r.revisions[0].at;
    r.revokedAt = "2026-01-03T02:00:00.000Z"; r.revokeReason = "误录";
    const next = structuredClone(room.scheme); next.version = 2; next.name = "新方案"; next.createdAt = "2026-01-04T00:00:00.000Z";
    source.data.schemes.push(next); room.scheme = next;
    room.configHistory.push({ at: next.createdAt, scheme: next, mode: "standard" });
    room.memberships.push({ at: next.createdAt, playerIds: [...room.currentPlayerIds].reverse() }); room.currentPlayerIds = [...room.currentPlayerIds].reverse();
    source.references = inferReferences(source.data);
    const cloudSubset = structuredClone(source); cloudSubset.data.rooms = []; cloudSubset.data.rounds = []; cloudSubset.references = { rooms: {}, rounds: {} };
    await commit(client,await prepare(client,cloudSubset));
    const beforeRestore = await loadBackup(client); assert.equal(beforeRestore.data.rooms.length,0);
    await commit(client,await prepare(client,source));
    const restored = await loadBackup(client);
    assert.deepEqual(restored.data,{ ...parseBackup(source).data, revision: 2 });
    assert.equal(restored.references.rounds[r.id].configVersion,1); assert.equal(restored.references.rooms[room.id].configVersion,2);
    assert.equal(statistics(restored.data.rounds,r.playerIds)[0].played,0);
    const nextCommand = await tx(client,() => executeCommand(client,{ requestId: randomUUID(), expectedRevision: 2,
      command: { action: "round.save",payload: { roomId: room.id,input: { emperorId: room.currentPlayerIds[0],guardId: room.currentPlayerIds[1],order: room.currentPlayerIds,adjustmentReason: "" } } } }));
    assert.ok(nextCommand.entityId); assert.equal((await loadBackup(client)).references.rounds[nextCommand.entityId!].configVersion,2);
  } finally { await engine.close(); }
});

test("同 ID 冲突以追加修订恢复，保留旧规则；再次导入不追加修订", async () => {
  const { client,engine } = await localDatabase();
  try {
    const source = importFixture(), r = source.data.rounds[0];
    await commit(client,await prepare(client,source));
    const original = structuredClone(r);
    r.order = [...r.order].reverse();
    Object.assign(r,calculate(r.playerIds,r.emperorId,r.guardId,r.order,r.scheme,r.mode,1)); r.finalScores = { ...r.autoScores };
    const choices: ImportChoices = { [`round:${r.id}`]: "replace" };
    await commit(client,await prepare(client,source,choices));
    const restored = (await loadBackup(client)).data.rounds[0];
    assert.equal(restored.ruleVersion,1); assert.deepEqual(restored.revisions[0].previous,roundData(original));
    assert.deepEqual(restored.finalScores,r.finalScores);
    const repeat = await commit(client,await prepare(client,source));
    assert.equal(repeat.changes.replaced,0); assert.equal((await loadBackup(client)).data.rounds[0].revisions.length,1);
    const incompatible = structuredClone(source); incompatible.data.rounds[0].ruleVersion = 2;
    Object.assign(incompatible.data.rounds[0],calculate(r.playerIds,r.emperorId,r.guardId,r.order,r.scheme,r.mode,2)); incompatible.data.rounds[0].finalScores = { ...incompatible.data.rounds[0].autoScores };
    assert.ok(buildImportPlan(await loadBackup(client),parseBackup(incompatible),choices).preview.blockers.length);
  } finally { await engine.close(); }
});

test("并发版本、凭据篡改和事务中途失败完整回滚", async () => {
  const { client,engine } = await localDatabase();
  try {
    const source = importFixture(), input = await prepare(client,source);
    const realNow = Date.now;
    try {
      const expiredNow = realNow()+16*60*1000; Date.now = () => expiredNow;
      await assert.rejects(() => commit(client,input),/已过期/);
    } finally { Date.now = realNow; }
    await assert.rejects(() => commit(client,{ ...input,token: input.token + "x" }),/凭据/);
    const altered = structuredClone(input); (altered.backup as Backup).data.players[0].name = "篡改";
    await assert.rejects(() => commit(client,altered),/已改变/);
    await assert.rejects(() => tx(client,() => commitImport(client,input,{ ...session,token: "other" })),/当前登录会话/);
    await tx(client,() => executeCommand(client,{ requestId: randomUUID(), expectedRevision: 0, command: { action: "player.add", payload: { name: "其他设备" } } }));
    await assert.rejects(() => commit(client,input),/云端数据已改变/);
    const ready = await prepare(client,source), before = await loadBackup(client);
    // Force a real SQL failure after players/rooms/rounds have been inserted.
    await client.query("create function public.fail_import_test() returns trigger language plpgsql as 'begin raise exception ''forced import failure''; end'");
    await client.query("create trigger fail_import before insert on public.import_items for each row execute function public.fail_import_test()");
    await assert.rejects(() => commit(client,ready),/forced import failure/);
    assert.deepEqual((await loadBackup(client)).data,before.data);
    assert.equal((await client.query("select count(*)::int as n from public.import_batches")).rows[0].n,0);
    await client.query("drop trigger fail_import on public.import_items");
    await commit(client,ready);
    assert.equal((await loadBackup(client)).data.rounds.length,1);
  } finally { await engine.close(); }
});

test("导入 HTTP：未登录拒绝；流式限制字节数，损坏 JSON 不进入数据库", async () => {
  for (const kind of ["preview","prepare","commit","result"] as const) {
    const response = await importHandler(kind)(new Request(`https://scorekeeper.example.test/api/import/${kind}`,{ method: kind === "result" ? "GET" : "POST" }));
    assert.equal(response.status,401);
  }
  await assert.rejects(() => readImportRequest(new Request("https://example.test",{ method: "POST", headers: { "Content-Type": "application/json" }, body: "[" })),/有效的 UTF-8 JSON/);
  await assert.rejects(() => readImportRequest(new Request("https://example.test",{ method: "POST", headers: { "Content-Type": "application/json" }, body: " ".repeat(IMPORT_REQUEST_LIMIT+1) })),/过大/);
});

test("200 局批量导入与再导入：按有效对局统计，不重复加分；空备份不删除数据", async () => {
  const { client,engine } = await localDatabase();
  try {
    const source = importFixture(), original = source.data.rounds[0];
    source.data.rounds = Array.from({ length: 200 },(_,i) => {
      const r = structuredClone(original); r.id = randomUUID(); r.number = i+1;
      r.createdAt = new Date(Date.parse(original.createdAt)+i*6*60*1000).toISOString(); r.updatedAt = r.createdAt;
      r.guardId = r.playerIds[1];
      Object.assign(r,calculate(r.playerIds,r.emperorId,r.guardId,r.order,r.scheme,r.mode,1)); r.finalScores = { ...r.autoScores };
      return r;
    });
    source.references = inferReferences(source.data);
    const ready = await prepare(client,source);
    let participantInserts = 0;
    const counted = new Proxy(client,{ get(target,key) {
      if (key !== "query") return Reflect.get(target,key);
      return (...args: Parameters<DbClient["query"]>) => {
        if (String(args[0]).startsWith("insert into public.round_players")) participantInserts++;
        return (target.query as (...args: unknown[]) => unknown)(...args);
      };
    } });
    await commit(counted,ready);
    assert.equal(participantInserts,4,"1,000 participant rows use four batches");
    const loaded = await loadBackup(client), totals = statistics(loaded.data.rounds,original.playerIds);
    assert.equal(totals.find(s => s.playerId === original.emperorId)!.points,600);
    assert.equal((await commit(client,await prepare(client,source))).changes.duplicate,209);
    assert.deepEqual(statistics((await loadBackup(client)).data.rounds,original.playerIds),totals);
    const empty = structuredClone(source); empty.data.players=[]; empty.data.rooms=[]; empty.data.rounds=[]; empty.data.schemes=[]; empty.references={ rooms:{},rounds:{} };
    await commit(client,await prepare(client,empty));
    assert.deepEqual((await loadBackup(client)).data,loaded.data);
  } finally { await engine.close(); }
});
