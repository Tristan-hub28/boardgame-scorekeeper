import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DEFAULT_FACTORS } from "../src/games/doudizhu/core.ts";

const origin = "http://127.0.0.1:5174";
const data = async () => {
  const response = await fetch(`${origin}/api/doudizhu/data`);
  assert.equal(response.status, 200);
  return response.json();
};
const command = async (action, payload, expectedRevision, requestId = randomUUID()) => {
  const response = await fetch(`${origin}/api/command`, { method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": "doudizhu-preview" },
    body: JSON.stringify({ action, payload, expectedRevision, requestId }) });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return { body, requestId };
};
const initial = await data(), players = initial.players.slice(0,3).map(p => p.id);
const created = await command("doudizhu.room.create", { name: "示例房间（自动测试）", players }, initial.revision);
const saveId = randomUUID();
const saved = await command("doudizhu.round.save", { roomId: created.body.entityId,
  input: { players, landlordId: players[0], winner: "landlord", factors: DEFAULT_FACTORS } }, created.body.revision, saveId);
const replayed = await command("doudizhu.round.save", { roomId: created.body.entityId,
  input: { players, landlordId: players[0], winner: "landlord", factors: DEFAULT_FACTORS } }, created.body.revision, saveId);
assert.equal(replayed.body.replayed, true);
assert.equal(replayed.body.entityId, saved.body.entityId);
const room = (await data()).rooms.find(item => item.id === created.body.entityId);
assert.equal(room.result.rounds.length, 1);
assert.deepEqual(room.result.totals, { [players[0]]: 2, [players[1]]: -1, [players[2]]: -1 });
console.log("PASS: real local HTTP create, settlement, idempotent retry and saved score readback.");
