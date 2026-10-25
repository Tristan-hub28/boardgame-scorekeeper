import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { calculate, judge } from "../src/games/baohuang/core/rules";
import { addPlayer, createRoom, emptyDatabase, saveRound, statistics } from "../src/domain/store";
import { validateDatabase } from "../src/data/validation";
import { applyCommand } from "../server/commands";
import { loadDatabase, saveChanges } from "../server/database";
import type { Mode, Outcome, RuleVersion, Scheme } from "../src/domain/types";
import { localDatabase } from "./local-database";

const pairs: [number, number, Outcome][] = [
  [1, 2, "royal"], [1, 3, "royal"], [1, 4, "royal"], [2, 3, "royal"],
  [1, 5, "draw"], [2, 4, "draw"],
  [2, 5, "civilian"], [3, 4, "civilian"], [3, 5, "civilian"], [4, 5, "civilian"],
];
const cases = pairs.flatMap(([e, g, o]) => [[e, g, o], [g, e, o]] as [number, number, Outcome][]);
function fixture(mode: Mode = "standard") {
  const db = emptyDatabase();
  const ids = ["A", "B", "C", "D", "E"].map((name) => addPlayer(db, name).id);
  const scheme: Scheme = {
    id: randomUUID(), version: 1, name: "V0.3 regression", gameType: "baohuang", createdAt: new Date().toISOString(),
    base: { royal: { emperor: 3, guard: 3, civilian: -2 }, draw: { emperor: 0, guard: 0, civilian: 0 }, civilian: { emperor: -3, guard: -3, civilian: 2 } },
    bonuses: [5, 3, 1, -1, -3], adjustments: { emperor: 1, guard: 2, civilian: 0 }, multiplier: 2,
    solo: { base: { royal: { emperor: 8, civilian: -2 }, draw: { emperor: 0, civilian: 0 }, civilian: { emperor: -8, civilian: 2 } }, adjustments: { emperor: 0, civilian: 0 } },
  };
  db.schemes.push(scheme);
  const room = createRoom(db, "规则测试", ids, scheme, mode);
  return { db, ids, room, scheme };
}
test("普通保皇对称展开恰好 20 种：8 胜 / 4 平 / 8 负", () => {
  assert.equal(new Set(cases.map(([e,g]) => `${e},${g}`)).size, 20);
  assert.deepEqual(["royal", "draw", "civilian"].map(o => cases.filter(c => c[2] === o).length), [8,4,8]);
  for (const [e,g,o] of cases) assert.equal(judge(e,g), o);
  for (const invalid of [0, 6, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => judge(invalid, 2)); assert.throws(() => judge(2, invalid));
  }
});
for (const [e, g, outcome] of cases) for (const mode of ["standard", "combined"] as const) {
  test(`前端计算和服务端重算：${e}/${g} ${mode} → ${outcome}`, () => {
    const { db, ids, room, scheme } = fixture(mode);
    const input = { emperorId: ids[e-1], guardId: ids[g-1], order: ids, adjustmentReason: "" };
    const computed = calculate(ids, input.emperorId, input.guardId, ids, scheme, mode);
    assert.equal(computed.outcome, outcome);
    ids.forEach((id, rank) => {
      const role = rank === e-1 ? "emperor" : rank === g-1 ? "guard" : "civilian";
      assert.equal(computed.autoScores[id], mode === "standard" ? scheme.base[outcome][role]
        : (scheme.base[outcome][role] + scheme.bonuses[rank] + scheme.adjustments[role]) * scheme.multiplier);
    });
    applyCommand(db, { action: "round.save", payload: { roomId: room.id, input: {
      ...input, outcome: "forged", ruleVersion: 1, autoScores: { forged: 999 },
    } } });
    assert.equal(db.rounds[0].ruleVersion, 2);
    assert.equal(db.rounds[0].outcome, outcome);
    assert.deepEqual(db.rounds[0].autoScores, computed.autoScores);
    assert.deepEqual(db.schemes[0], scheme);
  });
}
test("旧版 20 种历史结果可读取、修订、撤销；新版不改写旧积分", () => {
  const { db, ids, room, scheme } = fixture();
  for (const [e,g] of cases) {
    const input = { emperorId: ids[e-1], guardId: ids[g-1], order: ids, adjustmentReason: "" };
    const round = saveRound(db, room.id, input);
    const legacy = calculate(ids, input.emperorId, input.guardId, ids, scheme, "standard", 1);
    const expected = e <= 3 && g <= 3 ? "royal" : e >= 3 && g >= 3 ? "civilian" : "draw";
    assert.equal(legacy.outcome, expected);
    delete round.ruleVersion;
    Object.assign(round, legacy, { finalScores: { ...legacy.autoScores } });
  }
  const snapshot = structuredClone(db);
  const stats = statistics(db.rounds, ids);
  validateDatabase(db);
  assert.deepEqual(db, snapshot);
  applyCommand(db, { action: "player.rename", payload: { playerId: ids[0], name: "A renamed" } });
  assert.deepEqual(db.rounds, snapshot.rounds);
  assert.deepEqual(statistics(db.rounds, ids), stats);
  const old = db.rounds.find(r => r.emperorId === ids[0] && r.guardId === ids[3])!;
  applyCommand(db, { action: "round.save", payload: { roomId: room.id, roundId: old.id,
    input: { emperorId: old.emperorId, guardId: old.guardId, order: ids, adjustmentReason: "", editReason: "修订旧局" } } });
  assert.equal(old.outcome, "draw");
  assert.equal(old.ruleVersion, 1);
  assert.deepEqual(old.revisions[0].previous.autoScores, snapshot.rounds.find(r => r.id === old.id)!.autoScores);
  applyCommand(db, { action: "round.revoke", payload: { roundId: old.id, reason: "撤销旧局" } });
  saveRound(db, room.id, { emperorId: ids[0], guardId: ids[3], order: ids, adjustmentReason: "" });
  assert.equal(db.rounds.at(-1)!.outcome, "royal");
  validateDatabase(db);
  const corrupt = structuredClone(db);
  corrupt.rounds.at(-1)!.ruleVersion = 99 as RuleVersion;
  assert.throws(() => validateDatabase(corrupt), /规则版本/);
  corrupt.rounds.at(-1)!.ruleVersion = null as unknown as RuleVersion;
  assert.throws(() => validateDatabase(corrupt), /规则版本/);
});

test("真实 PostgreSQL migration：旧数据不变，双版本全部组合、独保和错误结果约束", async () => {
  const { engine, client } = await localDatabase(false);
  try {
    const { db, ids, room, scheme } = fixture();
    const legacy = saveRound(db, room.id, { emperorId: ids[0], guardId: ids[3], order: ids, adjustmentReason: "" });
    legacy.ruleVersion = 1;
    Object.assign(legacy, calculate(ids, ids[0], ids[3], ids, scheme, "standard", 1));
    legacy.finalScores = { ...legacy.autoScores };
    await client.query("BEGIN");
    await saveChanges(client, emptyDatabase(), db);
    await client.query("COMMIT");
    const before = await loadDatabase(client);
    const rawBefore = await client.query("select to_jsonb(r) as row from public.rounds r");
    await engine.exec(readFileSync("supabase/migrations/20261023000100_baohuang_rules_v2.sql", "utf8"));
    assert.deepEqual(await loadDatabase(client), before);
    assert.deepEqual((await client.query("select to_jsonb(r) as row from public.rounds r")).rows, rawBefore.rows);
    await engine.exec(readFileSync("supabase/tests/20261022_migration_smoke.sql", "utf8"));

    for (const version of [1,2] as const) {
      for (const [e,g,expected] of [...cases, ...[1,2,3,4,5].map(n => [n,n,n === 1 ? "royal" : n === 2 ? "draw" : "civilian"] as [number,number,Outcome])]) {
        const draft = structuredClone(before);
        const round = saveRound(draft, room.id, { emperorId: ids[e-1], guardId: ids[g-1], order: ids, adjustmentReason: "" });
        round.ruleVersion = version;
        Object.assign(round, calculate(ids, ids[e-1], ids[g-1], ids, scheme, "standard", version));
        round.finalScores = { ...round.autoScores };
        if (version === 2 || e === g) assert.equal(round.outcome, expected);
        for (const outcome of ["royal", "draw", "civilian"] as const) {
          const attempt = structuredClone(draft);
          attempt.rounds.at(-1)!.outcome = outcome;
          await client.query("BEGIN");
          try {
            const write = async () => {
              await saveChanges(client, before, attempt);
              await client.query("SET CONSTRAINTS ALL IMMEDIATE");
            };
            if (outcome === round.outcome) {
              await write();
              const loaded = await loadDatabase(client);
              assert.equal(loaded.rounds.find(r => r.id === round.id)!.ruleVersion, version);
              const edited = structuredClone(loaded);
              saveRound(edited, room.id, { emperorId: ids[e-1], guardId: ids[g-1], order: ids,
                adjustmentReason: "", editReason: "version persistence" }, round.id);
              await client.query("SET CONSTRAINTS ALL DEFERRED");
              await saveChanges(client, loaded, edited);
              await client.query("SET CONSTRAINTS ALL IMMEDIATE");
              assert.equal((await client.query("select previous_rule_version from public.round_revisions where round_id=$1", [round.id])).rows[0].previous_rule_version, version);
              const editedLoaded = await loadDatabase(client);
              const revoked = structuredClone(editedLoaded);
              applyCommand(revoked, { action: "round.revoke", payload: { roundId: round.id, reason: "test revoke" } });
              await saveChanges(client, editedLoaded, revoked);
              assert.ok((await loadDatabase(client)).rounds.find(r => r.id === round.id)!.revokedAt);
            } else await assert.rejects(write, /invalid outcome/);
          } finally { await client.query("ROLLBACK"); }
        }
      }
    }
    assert.deepEqual(await loadDatabase(client), before);
  } finally { await engine.close(); }
});
