import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { localDatabase } from "./local-database";
import { loadFullBackup } from "../server/full-backup";
import { applyGuandanCommand } from "../server/guandan-service";
import { applyDoudizhuCommand } from "../server/doudizhu-service";
import { applyGoujiCommand, DEFAULT_GOUJI_SCHEME_ID } from "../server/gouji-service";
import { executeCommand } from "../server/http";
import { commitFullRestore, parseFullBackup, prepareFullRestore, previewFullRestore, validateFullRestorePlan } from "../server/full-restore";

test("full backup includes all four games and source history, including empty snapshots", async () => {
  const { engine, client } = await localDatabase();
  try {
    await client.query("create schema supabase_migrations");
    await client.query("create table supabase_migrations.schema_migrations(version text primary key)");
    assert.deepEqual((await loadFullBackup(client)).counts, { rooms: 0, players: 0, rounds: 0,
      games: { baohuang: 0, gouji: 0, guandan: 0, doudizhu: 0 } });
    const ids = Array.from({ length: 6 }, () => randomUUID());
    for (const [index, id] of ids.entries()) await client.query("insert into public.players(id,name) values($1,$2)", [id, `玩家${index}`]);
    await client.query("begin");
    const guandan = await applyGuandanCommand(client, { action: "guandan.room.create", payload: { name: "掼蛋", lineup: ids.slice(0, 4) } });
    const doudizhu = await applyDoudizhuCommand(client, { action: "doudizhu.room.create", payload: { name: "斗地主", players: ids.slice(0, 3) } });
    const gouji = await applyGoujiCommand(client, { action: "gouji.room.create", payload: { name: "够级",
      participants: ids.map((playerId, index) => ({ playerId, federation: index < 3 ? "a" : "b" })),
      scheme: { id: DEFAULT_GOUJI_SCHEME_ID, version: 1 }, regularCount: 1 } });
    await applyGuandanCommand(client, { action: "guandan.hand.save", payload: {
      roomId: guandan.entityId, input: { order: ids.slice(0, 4) } } });
    await applyDoudizhuCommand(client, { action: "doudizhu.round.save", payload: {
      roomId: doudizhu.entityId, input: { players: ids.slice(0, 3), landlordId: ids[0], winner: "landlord",
        factors: { bid: 1, bombs: 0, rocket: false, spring: "none" } } } });
    const group = await applyGoujiCommand(client, { action: "gouji.group.create", payload: { roomId: gouji.entityId } });
    await applyGoujiCommand(client, { action: "gouji.round.save", payload: { groupId: group.entityId,
      kind: "regular", slot: 1, input: { participants: ids.map((playerId, index) => ({ playerId,
        federation: index < 3 ? "a" : "b" })), order: ids, openings: { [ids[0]]: "open" },
        events: [{ type: "muff", playerId: ids[1] }] } } });
    const bao = async (action: string, payload: Record<string, unknown>) => executeCommand(client, {
      requestId: randomUUID(), expectedRevision: Number((await client.query("select revision from public.scorekeeper_state where id=true")).rows[0].revision),
      command: { action, payload },
    });
    const scheme = { id: randomUUID(), version: 1, name: "保皇备份测试", gameType: "baohuang",
      createdAt: new Date().toISOString(), base: {
        royal: { emperor: 3, guard: 3, civilian: -2 }, draw: { emperor: 0, guard: 0, civilian: 0 },
        civilian: { emperor: -3, guard: -3, civilian: 2 } }, bonuses: [0, 0, 0, 0, 0],
      adjustments: { emperor: 0, guard: 0, civilian: 0 }, multiplier: 1 };
    await bao("scheme.add", { scheme });
    const baoRoom = await bao("room.create", { name: "已归档保皇", playerIds: ids.slice(0, 5),
      scheme: { id: scheme.id, version: 1 }, mode: "standard" });
    await bao("round.save", { roomId: baoRoom.entityId, input: { emperorId: ids[0], guardId: ids[1],
      order: ids.slice(0, 5), adjustmentReason: "" } });
    const archivedAt = new Date().toISOString();
    await client.query("update public.rooms set status='ended',ended_at=$2,archived_at=$2 where id=$1", [baoRoom.entityId, archivedAt]);
    const archivedRow = (await client.query("select created_at,ended_at,archived_at from public.rooms where id=$1", [baoRoom.entityId])).rows[0];
    assert.ok(new Date(archivedRow.ended_at) >= new Date(archivedRow.created_at), JSON.stringify(archivedRow));
    await client.query("commit");
    const snapshot = await loadFullBackup(client);
    const damaged = structuredClone(snapshot);
    damaged.raw.players[0].name = "篡改";
    assert.throws(() => parseFullBackup(damaged), /完整性/);
    const duplicate = structuredClone(snapshot);
    duplicate.raw.rooms.push(duplicate.raw.rooms[0]);
    duplicate.sha256 = createHash("sha256").update(JSON.stringify({ data: duplicate.data, raw: duplicate.raw })).digest("hex");
    assert.throws(() => parseFullBackup(duplicate), /重复主键/);
    assert.deepEqual(snapshot.counts.games, { baohuang: 1, gouji: 1, guandan: 1, doudizhu: 1 });
    assert.equal(snapshot.counts.players, 6);
    assert.equal(snapshot.data.gouji.rooms.length, 1);
    assert.equal(snapshot.data.guandan.rooms.length, 1);
    assert.equal(snapshot.data.doudizhu.rooms.length, 1);
    assert.equal(snapshot.counts.rounds, 4);
    assert.ok(snapshot.data.baohuang.data.rooms[0].archivedAt);
    const existingPreview = await previewFullRestore(client, snapshot, "merge");
    assert.equal(existingPreview.duplicateRooms, 4);
    assert.deepEqual(existingPreview.conflicts, []);
    const target = await localDatabase();
    try {
      await target.client.query("create schema supabase_migrations");
      await target.client.query("create table supabase_migrations.schema_migrations(version text primary key)");
      const session = { token: "test-full-restore", csrfToken: "test", expiresAt: new Date(Date.now()+3600000).toISOString() };
      process.env.AUTH_SECRET = "a".repeat(64);
      const preview = await previewFullRestore(target.client, snapshot, "merge");
      assert.equal(preview.newRooms, 4);
      const prepared = prepareFullRestore(preview, snapshot, session);
      await target.client.query("begin");
      await validateFullRestorePlan(target.client, snapshot, "merge", session);
      const initialRequestId = randomUUID();
      const first = await commitFullRestore(target.client, snapshot, "merge", prepared.token, initialRequestId, session);
      await target.client.query("commit");
      assert.equal(first.roomsAdded, 4);
      await target.client.query("begin");
      const replayed = await commitFullRestore(target.client, snapshot, "merge", prepared.token, initialRequestId, session);
      await target.client.query("commit");
      assert.equal(replayed.replayed, true);
      const restored = await loadFullBackup(target.client);
      assert.deepEqual(restored.counts, snapshot.counts);
      const repeat = await previewFullRestore(target.client, snapshot, "merge");
      assert.equal(repeat.newRounds, 0);
      assert.deepEqual(repeat.conflicts, []);
      await applyDoudizhuCommand(client, { action: "doudizhu.round.save", payload: {
        roomId: doudizhu.entityId, input: { players: ids.slice(0, 3), landlordId: ids[1], winner: "farmers",
          factors: { bid: 1, bombs: 0, rocket: false, spring: "none" } } } });
      const newer = await loadFullBackup(client);
      const additive = await previewFullRestore(target.client, newer, "merge");
      assert.equal(additive.newRounds, 1);
      assert.deepEqual(additive.conflicts, []);
      const addToken = prepareFullRestore(additive, newer, session);
      await target.client.query("begin");
      await validateFullRestorePlan(target.client, newer, "merge", session);
      await commitFullRestore(target.client, newer, "merge", addToken.token, randomUUID(), session);
      await target.client.query("commit");
      assert.equal((await loadFullBackup(target.client)).data.doudizhu.rooms[0].entries.length, 2);
      const tokenHash = createHash("sha256").update(session.token).digest("hex");
      await target.client.query("insert into public.access_sessions(token_hash,csrf_hash,expires_at) values($1,$1,$2)",
        [tokenHash, new Date(Date.now()+3600000).toISOString()]);
      await assert.rejects(() => target.client.query("select public.full_restore_delete_room($1,$2)",
        [snapshot.data.guandan.rooms[0].id, "0".repeat(64)]), /Active session required/);
      await target.client.query("update public.rooms set name='更改后的房间' where id=$1", [snapshot.data.guandan.rooms[0].id]);
      const extra = await applyGuandanCommand(target.client, { action: "guandan.room.create", payload: {
        name: "备份外房间", lineup: ids.slice(0, 4) } });
      const overwrite = await previewFullRestore(target.client, snapshot, "overwrite");
      assert.equal(overwrite.replaceRooms, 4);
      assert.equal(overwrite.removeRooms, 1);
      const confirmOverwrite = prepareFullRestore(overwrite, snapshot, session);
      await target.client.query("begin");
      await validateFullRestorePlan(target.client, snapshot, "overwrite", session);
      const replaced = await commitFullRestore(target.client, snapshot, "overwrite", confirmOverwrite.token, randomUUID(), session);
      await target.client.query("commit");
      assert.equal(replaced.roomsReplaced, 4);
      const afterReplace = await loadFullBackup(target.client);
      assert.deepEqual(afterReplace.counts, snapshot.counts);
      assert.equal(afterReplace.data.guandan.rooms[0].name, "掼蛋");
      assert.ok(!afterReplace.raw.rooms.some(room => room.id === extra.entityId));
      const broken = structuredClone(snapshot);
      broken.raw.doudizhu_rounds[0].sequence = -1;
      broken.sha256 = createHash("sha256").update(JSON.stringify({ data: broken.data, raw: broken.raw })).digest("hex");
      const badPreview = await previewFullRestore(target.client, broken, "overwrite");
      const badToken = prepareFullRestore(badPreview, broken, session);
      const beforeFailure = await loadFullBackup(target.client);
      await target.client.query("begin");
      await assert.rejects(() => validateFullRestorePlan(target.client, broken, "overwrite", session),
        /备份数据无法完整恢复/);
      await target.client.query("commit");
      await target.client.query("begin");
      await assert.rejects(() => commitFullRestore(target.client, broken, "overwrite", badToken.token, randomUUID(), session));
      await target.client.query("rollback");
      const afterFailure = await loadFullBackup(target.client);
      assert.deepEqual(afterFailure.raw, beforeFailure.raw);
      assert.deepEqual(afterFailure.data.gouji, beforeFailure.data.gouji);
      assert.deepEqual(afterFailure.data.guandan, beforeFailure.data.guandan);
      assert.deepEqual(afterFailure.data.doudizhu, beforeFailure.data.doudizhu);
      assert.deepEqual(afterFailure.data.baohuang.data, beforeFailure.data.baohuang.data);
      await target.client.query("set role anon");
      try {
        await assert.rejects(() => target.client.query("select * from public.full_restore_batches"), /permission denied/);
        await assert.rejects(() => target.client.query("select public.full_restore_delete_room($1,$2)",
          [snapshot.data.guandan.rooms[0].id, tokenHash]), /permission denied/);
      } finally { await target.client.query("reset role"); }
    } finally { await target.engine.close(); }
  } finally { await engine.close(); }
});
