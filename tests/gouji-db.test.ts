import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { localDatabase } from "./local-database";
import { applyGoujiCommand, DEFAULT_GOUJI_SCHEME_ID, loadGoujiData } from "../server/gouji-service";
import type { RoundInput } from "../src/games/gouji/core/types";
import { makeGoujiBackup, parseGoujiBackup } from "../src/games/gouji/backup";
import { defaultScheme } from "../src/games/gouji/core/rules";
import { goujiPlayerHistory } from "../src/games/gouji/history";
import { buildRankingSnapshot } from "../src/modules/rankings/statistics";
import { emptyDatabase } from "../src/domain/store";
import { loadBackup } from "../server/postgres/backup";

test("isolated database persists real lineup, group result, revision, revocation and replacement", async () => {
  const { engine, client } = await localDatabase();
  try {
    const ids = Array.from({ length: 7 }, () => randomUUID());
    for (const [index, id] of ids.entries()) await client.query(
      "insert into public.players(id,name) values($1,$2)", [id, `玩家${index + 1}`]);
    const lineup = ids.slice(0, 6).map((playerId, index) => ({ playerId, federation: index < 3 ? "a" : "b" })) as RoundInput["participants"];
    await client.query("begin");
    const roomId = (await applyGoujiCommand(client, { action: "gouji.room.create", payload: {
      name: "周末够级", participants: lineup,
      scheme: { id: DEFAULT_GOUJI_SCHEME_ID, version: 1 }, regularCount: 2,
    } })).entityId!;
    await client.query("commit");
    const baohuangBackup = await loadBackup(client);
    assert.equal(baohuangBackup.data.rooms.length, 0);
    assert.deepEqual(baohuangBackup.references.rooms, {});
    const groupId = (await applyGoujiCommand(client, { action: "gouji.group.create", payload: { roomId } })).entityId!;
    const firstInput: RoundInput = { participants: lineup, order: [ids[0], ids[3], ids[1], ids[4], ids[2], ids[5]], openings: {}, events: [] };
    const firstId = (await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId, kind: "regular", slot: 1, input: firstInput,
    } })).entityId!;
    await assert.rejects(() => client.query("update public.gouji_rounds set input=$2,row_version=row_version+1 where id=$1",
      [firstId, { ...firstInput, openings: { [ids[0]]: "open" } }]));
    const swapped = [...lineup] as RoundInput["participants"];
    swapped[1] = { playerId: ids[6], federation: "a" };
    await applyGoujiCommand(client, { action: "gouji.room.lineup", payload: { roomId, participants: swapped } });
    const secondInput: RoundInput = { participants: swapped, order: [ids[0], ids[3], ids[6], ids[4], ids[2], ids[5]], openings: {}, events: [] };
    const secondId = (await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId, kind: "regular", slot: 2, input: secondInput,
    } })).entityId!;
    let data = await loadGoujiData(client);
    assert.equal(data.groups[0].result.status, "settled");
    assert.equal(data.groups[0].result.players.length, 7);
    let standings = buildRankingSnapshot(emptyDatabase(), data);
    assert.equal(standings.teams.length, 1, "swapped A is excluded; unchanged B remains eligible");
    assert.equal(standings.players.find(row => row.playerId === ids[6])?.gouji.played, 1);
    await assert.rejects(() => applyGoujiCommand(client, { action: "gouji.group.config", payload: {
      groupId, regularCount: 1, reason: "缩短局数",
    } }));
    assert.equal(data.rounds[0].input.participants[1].playerId, ids[1]);
    const revised = structuredClone(firstInput);
    revised.events.push({ type: "burn", playerId: ids[0], counterLevel: 1 });
    await applyGoujiCommand(client, { action: "gouji.round.save", payload: { groupId, roundId: firstId, input: revised, editReason: "补记反烧" } });
    data = await loadGoujiData(client);
    assert.equal(data.rounds.find(r => r.id === firstId)?.revisions.length, 1);
    assert.equal(data.rounds.find(r => r.id === firstId)?.revisions[0].previous.result.playerScores[ids[0]], 4);
    await applyGoujiCommand(client, { action: "gouji.round.revoke", payload: { roundId: secondId, reason: "录入错误" } });
    data = await loadGoujiData(client);
    assert.equal(data.groups[0].result.status, "in-progress");
    assert.equal(data.groups[0].result.players.length, 0);
    assert.equal(goujiPlayerHistory(data, roomId).find(row => row.playerId === ids[6])?.playedRounds, undefined);
    standings = buildRankingSnapshot(emptyDatabase(), data);
    assert.equal(standings.teams.length, 0);
    assert.equal(standings.players.find(row => row.playerId === ids[0])?.gouji.played, 0);
    const replacementId = (await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId, kind: "regular", slot: 2, input: secondInput,
    } })).entityId!;
    assert.notEqual(replacementId, secondId);
    data = await loadGoujiData(client);
    assert.equal(data.groups[0].result.status, "settled");
    assert.equal(data.rounds.length, 3);
    assert.equal(goujiPlayerHistory(data, roomId).find(row => row.playerId === ids[6])?.groups, 1);
    standings = buildRankingSnapshot(emptyDatabase(), data);
    assert.equal(standings.teams.length, 1);
    assert.equal(standings.players.find(row => row.playerId === ids[6])?.gouji.played, 1);
    const nextGroupId = (await applyGoujiCommand(client, { action: "gouji.group.create", payload: { roomId } })).entityId!;
    await applyGoujiCommand(client, { action: "gouji.group.config", payload: {
      groupId: nextGroupId, regularCount: 1, reason: "本组约定一局",
    } });
    data = await loadGoujiData(client);
    assert.equal(data.groups.find(g => g.id === nextGroupId)?.regularCount, 1);
    assert.equal(data.groups.find(g => g.id === nextGroupId)?.revisions[0].previousRegularCount, 2);
    const backup = parseGoujiBackup(makeGoujiBackup(data));
    const restored = await localDatabase();
    try {
      await restored.client.query("begin");
      await applyGoujiCommand(restored.client, { action: "gouji.backup.import", payload: { backup } });
      await restored.client.query("commit");
      const after = await loadGoujiData(restored.client);
      assert.deepEqual(after.rooms, data.rooms);
      assert.deepEqual(after.rounds, data.rounds);
      assert.deepEqual(after.groups, data.groups);
      await assert.rejects(() => applyGoujiCommand(restored.client, { action: "gouji.backup.import", payload: { backup } }));
      await applyGoujiCommand(restored.client, { action: "gouji.group.delete", payload: { groupId, reason: "整组作废" } });
      const deleted = await loadGoujiData(restored.client);
      assert.equal(goujiPlayerHistory(deleted, roomId).length, 0);
      assert.equal(buildRankingSnapshot(emptyDatabase(), deleted).players.length, 0);
    } finally { await restored.engine.close(); }
  } finally { await engine.close(); }
});

test("editing a regular round requires an explicit extra-round choice and revokes it atomically", async () => {
  const { engine, client } = await localDatabase();
  try {
    const ids = Array.from({ length: 6 }, () => randomUUID());
    for (const [i, id] of ids.entries()) await client.query("insert into public.players(id,name) values($1,$2)", [id, `加赛玩家${i}`]);
    const scheme = { ...defaultScheme(randomUUID(), "2026-10-25T00:00:00.000Z"),
      name: "加赛测试方案", rankPoints: [0, 0, 0, 0, 0, 0], circlePoints: 0, tieMode: "extra" };
    await applyGoujiCommand(client, { action: "gouji.scheme.add", payload: { scheme } });
    const lineup = ids.map((playerId, i) => ({ playerId, federation: i < 3 ? "a" : "b" }));
    await client.query("begin");
    const roomId = (await applyGoujiCommand(client, { action: "gouji.room.create", payload: {
      name: "加赛测试", participants: lineup, scheme: { id: scheme.id, version: 1 }, regularCount: 1,
    } })).entityId!;
    await client.query("commit");
    const groupId = (await applyGoujiCommand(client, { action: "gouji.group.create", payload: { roomId } })).entityId!;
    const regular: RoundInput = { participants: lineup as RoundInput["participants"],
      order: ids as RoundInput["order"], openings: {}, events: [] };
    const regularId = (await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId, kind: "regular", slot: 1, input: regular,
    } })).entityId!;
    const extra: RoundInput = { ...regular, events: [{ type: "burn", playerId: ids[0], counterLevel: 0 }] };
    const extraId = (await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId, kind: "extra", slot: 1, input: extra,
    } })).entityId!;
    const changed: RoundInput = { ...regular, events: [{ type: "burn", playerId: ids[3], counterLevel: 0 }] };
    await assert.rejects(() => applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId, roundId: regularId, input: changed, editReason: "补记烧牌",
    } }), /加赛/);
    await client.query("begin");
    await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId, roundId: regularId, input: changed, editReason: "补记烧牌", extraPolicy: "revoke",
    } });
    await client.query("commit");
    const data = await loadGoujiData(client);
    assert.equal(data.groups[0].result.outcome, "b");
    assert.ok(data.rounds.find(r => r.id === extraId)?.revokedAt);
    assert.match(data.rounds.find(r => r.id === extraId)?.revokeReason ?? "", /历史修订|常规局修订/);
    assert.equal(data.groups[0].result.players.length, 6);
    const secondGroupId = (await applyGoujiCommand(client, { action: "gouji.group.create", payload: { roomId } })).entityId!;
    const secondRegularId = (await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId: secondGroupId, kind: "regular", slot: 1, input: regular,
    } })).entityId!;
    const secondExtraId = (await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId: secondGroupId, kind: "extra", slot: 1, input: extra,
    } })).entityId!;
    await client.query("begin");
    await applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId: secondGroupId, roundId: secondRegularId, input: changed,
      editReason: "补记第二组烧牌", extraPolicy: "keep",
    } });
    await client.query("commit");
    const kept = await loadGoujiData(client);
    assert.equal(kept.groups.find(g => g.id === secondGroupId)?.result.outcome, "b");
    assert.ok(kept.rounds.find(r => r.id === secondExtraId)?.excludedAt);
    assert.equal(kept.rounds.find(r => r.id === secondExtraId)?.revokedAt, undefined);
    assert.equal(kept.groups.find(g => g.id === secondGroupId)?.result.extraRecorded, 1);
    assert.equal(kept.groups.find(g => g.id === secondGroupId)?.result.extraCompleted, 0);
    await assert.rejects(() => applyGoujiCommand(client, { action: "gouji.round.save", payload: {
      groupId: secondGroupId, roundId: secondExtraId, input: extra, editReason: "不应重新计分",
    } }), /仅留历史/);
    await applyGoujiCommand(client, { action: "gouji.group.config", payload: {
      groupId: secondGroupId, regularCount: 2, reason: "调整后续常规局数",
    } });
    const expanded = await loadGoujiData(client);
    assert.equal(expanded.groups.find(g => g.id === secondGroupId)?.result.status, "in-progress");
    assert.equal(expanded.groups.find(g => g.id === secondGroupId)?.result.extraCompleted, 0);
    assert.doesNotThrow(() => parseGoujiBackup(makeGoujiBackup(expanded)));
  } finally { await engine.close(); }
});

test("Gouji tables reject direct reads by anonymous and authenticated roles", async () => {
  const { engine, client } = await localDatabase();
  try {
    for (const role of ["anon", "authenticated"]) {
      await client.query(`set role ${role}`);
      try {
        await assert.rejects(() => client.query("select * from public.gouji_rounds"));
        await assert.rejects(() => client.query("select * from public.gouji_scheme_versions"));
      } finally { await client.query("reset role"); }
    }
  } finally { await engine.close(); }
});
