import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { localDatabase } from "./local-database";
import { applyGuandanCommand, loadGuandanData } from "../server/guandan-service";
import { executeCommand } from "../server/write-service";
import { DEFAULT_RULES } from "../src/games/guandan/core";

test("isolated migration persists Guandan without changing Baohuang and replays edits", async () => {
  const { engine, client } = await localDatabase();
  try {
    const ids = Array.from({ length: 4 }, () => randomUUID());
    for (const [i,id] of ids.entries()) await client.query("insert into public.players(id,name) values($1,$2)", [id, `掼蛋玩家${i}`]);
    const created = await applyGuandanCommand(client, { action: "guandan.room.create", payload: { name: "测试房间", lineup: ids } });
    const roomId = created.entityId!;
    const original = (await loadGuandanData(client)).rooms[0];
    assert.deepEqual(original.result.levels, [0,0]);
    const one = await applyGuandanCommand(client, { action: "guandan.hand.save", payload: {
      roomId, input: { order: [ids[0],ids[1],ids[2],ids[3]] },
    } });
    const two = await applyGuandanCommand(client, { action: "guandan.hand.save", payload: {
      roomId, input: { order: [ids[2],ids[0],ids[3],ids[1]] },
    } });
    assert.deepEqual((await loadGuandanData(client)).rooms[0].result.levels, [3,2]);
    const custom = structuredClone(DEFAULT_RULES); custom.preset = "custom" as const; custom.upgrades[2] = 6;
    await applyGuandanCommand(client, { action: "guandan.room.rules", payload: { roomId, rules: custom } });
    let room = (await loadGuandanData(client)).rooms[0];
    assert.deepEqual(room.result.levels, [3,2]);
    assert.deepEqual(room.ruleVersions.map(rule => rule.version), [1,2]);
    assert.equal(room.entries.find((e): e is Extract<typeof e, { kind: "hand" }> => e.id === one.entityId && e.kind === "hand")?.rules.version, 1);
    await applyGuandanCommand(client, { action: "guandan.hand.save", payload: {
      roomId, entryId: one.entityId, input: { order: [ids[0],ids[2],ids[3],ids[1]] }, reason: "修正名次",
    } });
    room = (await loadGuandanData(client)).rooms[0];
    assert.deepEqual(room.result.levels, [1,2]);
    assert.equal(room.entries.find((e): e is Extract<typeof e, { kind: "hand" }> => e.id === one.entityId && e.kind === "hand")?.revisions?.length, 1);
    await applyGuandanCommand(client, { action: "guandan.entry.revoke", payload: { roomId, entryId: two.entityId, reason: "误录" } });
    assert.deepEqual((await loadGuandanData(client)).rooms[0].result.levels, [1,0]);
    const legacy = await client.query("select count(*)::int as count from public.rounds");
    assert.equal(legacy.rows[0].count, 0);
    const type = await client.query("select game_type from public.rooms where id=$1", [roomId]);
    assert.equal(type.rows[0].game_type, "guandan");
    await assert.rejects(() => client.query("update public.guandan_rule_versions set snapshot='{}'::jsonb where room_id=$1", [roomId]));
  } finally { await engine.close(); }
});

test("Guandan tables do not grant direct anonymous reads", async () => {
  const { engine, client } = await localDatabase();
  try {
    await client.query("begin");
    await client.query("set local role anon");
    await assert.rejects(() => client.query("select * from public.guandan_entries"));
    await client.query("rollback");
  } finally { await engine.close(); }
});

test("shared command lock replays a duplicate request without a second upgrade", async () => {
  const { engine, client } = await localDatabase();
  try {
    const ids = Array.from({ length: 4 }, () => randomUUID());
    for (const [i,id] of ids.entries()) await client.query("insert into public.players(id,name) values($1,$2)", [id, `玩家${i}`]);
    const requestId = randomUUID();
    const input = { requestId, expectedRevision: 0, command: { action: "guandan.room.create", payload: { name: "去重房间", lineup: ids } } };
    const first = await executeCommand(client, input);
    const replayed = await executeCommand(client, input);
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.entityId, first.entityId);
    assert.equal((await loadGuandanData(client)).rooms.length, 1);
    await assert.rejects(() => executeCommand(client, { ...input, command: { action: "guandan.room.create", payload: { name: "另一房间", lineup: ids } } }));
    const handRequest = { requestId: randomUUID(), expectedRevision: 1, command: { action: "guandan.hand.save", payload: {
      roomId: first.entityId!, input: { order: [ids[0],ids[1],ids[2],ids[3]] },
    } } };
    const saved = await executeCommand(client, handRequest);
    const duplicate = await executeCommand(client, handRequest);
    assert.equal(duplicate.replayed, true);
    assert.equal(duplicate.entityId, saved.entityId);
    assert.deepEqual((await loadGuandanData(client)).rooms[0].result.levels, [3,0]);
  } finally { await engine.close(); }
});
