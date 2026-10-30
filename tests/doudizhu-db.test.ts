import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { localDatabase } from "./local-database";
import { applyDoudizhuCommand, loadDoudizhuData } from "../server/doudizhu-service";
import { executeCommand } from "../server/write-service";
import { handleDoudizhuData } from "../server/doudizhu-http";
import { DEFAULT_FACTORS, DEFAULT_RULES } from "../src/games/doudizhu/core";

test("migration stores rounds, rule snapshots, corrections and roster changes without touching earlier games", async () => {
  const { engine, client } = await localDatabase();
  try {
    const ids = Array.from({ length: 4 }, () => randomUUID());
    for (const [i,id] of ids.entries()) await client.query("insert into public.players(id,name) values($1,$2)", [id, `斗地主玩家${i}`]);
    const create = await applyDoudizhuCommand(client, { action: "doudizhu.room.create", payload: { name: "测试斗地主", players: ids.slice(0,3) } });
    const roomId = create.entityId!;
    const firstInput = { players: ids.slice(0,3), landlordId: ids[0], winner: "landlord", factors: DEFAULT_FACTORS };
    const first = await applyDoudizhuCommand(client, { action: "doudizhu.round.save", payload: { roomId, input: firstInput } }, "actor-hash");
    const rules = structuredClone(DEFAULT_RULES); rules.baseScore = 2; rules.advanced.enabled = true;
    await applyDoudizhuCommand(client, { action: "doudizhu.room.rules", payload: { roomId, rules } });
    await applyDoudizhuCommand(client, { action: "doudizhu.room.players", payload: { roomId, players: [ids[1], ids[2], ids[3]] } });
    const second = await applyDoudizhuCommand(client, { action: "doudizhu.round.save", payload: { roomId, input: {
      players: [ids[1],ids[2],ids[3]], landlordId: ids[1], winner: "farmers", factors: { ...DEFAULT_FACTORS, bombs: 1 },
    } } });
    let room = (await loadDoudizhuData(client)).rooms[0];
    assert.deepEqual(room.ruleVersions.map(rule => rule.version), [1,2]);
    assert.equal(room.memberships.length, 2);
    assert.equal(room.entries[0].rules.baseScore, 1);
    assert.equal(room.entries[0].createdBy, "actor-hash");
    assert.equal(room.entries[1].rules.baseScore, 2);
    assert.equal(room.result.totals[ids[0]], 2);
    assert.equal(room.result.totals[ids[1]], -9);
    await executeCommand(client, { requestId: randomUUID(), expectedRevision: 0,
      command: { action: "player.remove", payload: { playerId: ids[0] } } });
    assert.equal((await client.query("select active from public.players where id=$1", [ids[0]])).rows[0].active, false,
      "former participants remain available to historical score records");
    await applyDoudizhuCommand(client, { action: "doudizhu.round.save", payload: { roomId, roundId: first.entityId,
      input: { ...firstInput, winner: "farmers" }, reason: "赢家录错" } });
    room = (await loadDoudizhuData(client)).rooms[0];
    assert.equal(room.result.totals[ids[0]], -2);
    assert.equal(room.entries[0].revisions?.length, 1);
    await applyDoudizhuCommand(client, { action: "doudizhu.round.revoke", payload: { roomId, roundId: second.entityId, reason: "重复录入" } });
    room = (await loadDoudizhuData(client)).rooms[0];
    assert.equal(room.result.totals[ids[0]], -2);
    assert.equal(room.result.totals[ids[1]], 1);
    assert.equal(room.result.rounds.length, 1);
    assert.equal((await client.query("select count(*)::int as n from public.rounds")).rows[0].n, 0);
    assert.equal((await client.query("select count(*)::int as n from public.guandan_entries")).rows[0].n, 0);
    await assert.rejects(() => client.query("update public.doudizhu_rule_versions set snapshot='{}'::jsonb where room_id=$1", [roomId]));
  } finally { await engine.close(); }
});

test("shared command lock makes repeated requests idempotent", async () => {
  const { engine, client } = await localDatabase();
  try {
    const ids = Array.from({ length: 3 }, () => randomUUID());
    for (const [i,id] of ids.entries()) await client.query("insert into public.players(id,name) values($1,$2)", [id, `玩家${i}`]);
    const created = await executeCommand(client, { requestId: randomUUID(), expectedRevision: 0,
      command: { action: "doudizhu.room.create", payload: { name: "去重房间", players: ids } } });
    const save = { requestId: randomUUID(), expectedRevision: 1, command: { action: "doudizhu.round.save", payload: {
      roomId: created.entityId, input: { players: ids, landlordId: ids[0], winner: "landlord", factors: DEFAULT_FACTORS },
    } } };
    const first = await executeCommand(client, save);
    const duplicate = await executeCommand(client, save);
    assert.equal(duplicate.replayed, true);
    assert.equal(duplicate.entityId, first.entityId);
    assert.deepEqual((await loadDoudizhuData(client)).rooms[0].result.totals, { [ids[0]]: 2, [ids[1]]: -1, [ids[2]]: -1 });
    await assert.rejects(() => executeCommand(client, { ...save, requestId: randomUUID() }));
  } finally { await engine.close(); }
});

test("斗地主 tables reject direct anonymous reads", async () => {
  const { engine, client } = await localDatabase();
  try {
    await client.query("begin"); await client.query("set local role anon");
    await assert.rejects(() => client.query("select * from public.doudizhu_rounds"));
    await client.query("rollback");
  } finally { await engine.close(); }
});

test("斗地主数据接口沿用现有登录权限", async () => {
  const response = await handleDoudizhuData(new Request("http://localhost/api/doudizhu/data"));
  assert.equal(response.status, 401);
});
