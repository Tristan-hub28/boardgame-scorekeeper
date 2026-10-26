import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { emptyDatabase } from "../src/domain/store";
import type { Round } from "../src/games/baohuang/core/types";
import { defaultScheme, settleGroup } from "../src/games/gouji/core/rules";
import type { GoujiData, GoujiGroup, GoujiRound } from "../src/games/gouji/model";
import { buildRankingSnapshot, compareWinRate, foldedWinRate, rankBy } from "../src/modules/rankings/statistics";

const ids = Array.from({ length: 9 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const now = "2026-10-26T00:00:00.000Z";
function fixture() {
  const db = emptyDatabase();
  db.players = ids.map((id, i) => ({ id, name: `玩家${i + 1}`, active: true, createdAt: now }));
  const gouji: GoujiData = { revision: 0, players: db.players, rooms: [], groups: [], rounds: [], schemes: [] };
  return { db, gouji };
}
function baoRound(players = ids.slice(0, 5), outcome: Round["outcome"] = "royal",
  emperorId = players[0], guardId = players[1], score = 3): Round {
  return { id: randomUUID(), roomId: randomUUID(), gameType: "baohuang", number: 1,
    playerIds: players, playerNames: Object.fromEntries(players.map(id => [id, id])),
    emperorId, guardId, order: players, outcome, scheme: {} as Round["scheme"], mode: "standard",
    autoScores: Object.fromEntries(players.map(id => [id, score])),
    finalScores: Object.fromEntries(players.map(id => [id, score])), adjustmentReason: "",
    createdAt: now, updatedAt: now, revisions: [] };
}
const scheme = defaultScheme(randomUUID(), now);
function goujiRound(groupId: string, players = ids.slice(0, 6), a = 5, b = -5,
  kind: GoujiRound["kind"] = "regular", slot = 1): GoujiRound {
  const participants = players.map((playerId, index) => ({ playerId, federation: index < 3 ? "a" as const : "b" as const }));
  return { id: randomUUID(), groupId, kind, slot, lineupVersion: 1,
    input: { participants: participants as GoujiRound["input"]["participants"],
      order: players as GoujiRound["input"]["order"], openings: {}, events: [] },
    result: { playerScores: Object.fromEntries(players.map((id, index) => [id, index < 3 ? a : b])),
      federationScores: { a, b }, details: Object.fromEntries(players.map(id => [id, []])) },
    playerNames: Object.fromEntries(players.map(id => [id, id])), createdAt: now, updatedAt: now,
    rowVersion: 0, revisions: [] };
}
function group(gouji: GoujiData, rounds: GoujiRound[], regularCount = 1): GoujiGroup {
  const id = rounds[0].groupId;
  gouji.rounds.push(...rounds);
  const result = settleGroup(rounds.map(round => ({ ...round, revoked: !!round.revokedAt,
    excluded: !!round.excludedAt })), regularCount, "draw");
  const value: GoujiGroup = { id, roomId: randomUUID(), number: gouji.groups.length + 1,
    regularCount, scheme, result, createdAt: now, updatedAt: now, revisions: [] };
  gouji.groups.push(value);
  return value;
}
const player = (snapshot: ReturnType<typeof buildRankingSnapshot>, id: string) => snapshot.players.find(row => row.playerId === id)!;

test("综合胜率折算平局、无最低场次；零场不入榜，积分按游戏隔离", () => {
  const { db, gouji } = fixture();
  db.rounds.push(baoRound(ids.slice(0, 5), "draw", ids[0], ids[1], 100));
  const groupId = randomUUID();
  group(gouji, [goujiRound(groupId, ids.slice(0, 6), 7, -7)]);
  const snapshot = buildRankingSnapshot(db, gouji);
  assert.deepEqual(player(snapshot, ids[0]).combined, { played: 2, wins: 1, draws: 1, losses: 0 });
  assert.equal(foldedWinRate(player(snapshot, ids[0]).combined), 75);
  assert.equal(player(snapshot, ids[0]).baohuang.points, 100);
  assert.equal(player(snapshot, ids[0]).gouji.points, 7);
  assert.equal(foldedWinRate({ played: 0, wins: 0, draws: 0, losses: 0 }), null);
  assert.equal(snapshot.players.some(row => row.playerId === ids[8]), false);
});

test("保皇从当前有效身份与最终分重算；独保不虚构侍卫", () => {
  const { db, gouji } = fixture();
  const normal = baoRound(ids.slice(0, 5), "royal", ids[0], ids[1], 11);
  const solo = baoRound(ids.slice(0, 5), "civilian", ids[2], ids[2], -4);
  db.rounds.push(normal, solo);
  let snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[2]).baohuang.emperor.played, 1);
  assert.equal(player(snapshot, ids[2]).baohuang.guard.played, 0);
  assert.equal(player(snapshot, ids[2]).baohuang.points, 7);
  normal.emperorId = ids[1]; normal.guardId = ids[0];
  snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[1]).baohuang.emperor.played, 1);
  assert.equal(player(snapshot, ids[0]).baohuang.guard.played, 1);
  normal.revokedAt = now;
  snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[1]).baohuang.points, -4);
  assert.equal(player(snapshot, ids[1]).baohuang.guard.played, 0);
});

test("够级未完成组仍计有效局积分；删除、补录后组级结果随当前结算变化", () => {
  const { db, gouji } = fixture();
  const groupId = randomUUID(), first = goujiRound(groupId, ids.slice(0, 6), 4, -4, "regular", 1);
  const second = goujiRound(groupId, ids.slice(0, 6), 2, -2, "regular", 2);
  const value = group(gouji, [first], 2);
  let snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[0]).gouji.points, 4);
  assert.equal(player(snapshot, ids[0]).gouji.played, 0);
  gouji.rounds.push(second);
  value.result = settleGroup([first, second].map(round => ({ ...round, revoked: false })), 2, "draw");
  snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[0]).gouji.played, 1);
  assert.equal(player(snapshot, ids[0]).gouji.points, 6);
  first.revokedAt = now;
  // Even a stale stored result cannot preserve a win after an effective round disappears.
  snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[0]).gouji.played, 0);
  assert.equal(player(snapshot, ids[0]).gouji.points, 2);
  first.revokedAt = undefined;
  snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[0]).gouji.played, 1);
  assert.equal(snapshot.teams[0].played, 1);
  value.deletedAt = now;
  assert.equal(buildRankingSnapshot(db, gouji).players.length, 0);
});

test("加赛只计一组；换人联邦退出固定队榜，另一联邦独立保留", () => {
  const { db, gouji } = fixture();
  const groupId = randomUUID();
  const first = goujiRound(groupId, ids.slice(0, 6), 1, -1, "regular", 1);
  const extra = goujiRound(groupId, [ids[6], ids[1], ids[0], ids[5], ids[3], ids[4]], 2, -2, "extra", 1);
  group(gouji, [first, extra]);
  const snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(snapshot.teams.length, 1);
  assert.deepEqual(snapshot.teams[0].playerIds, ids.slice(3, 6));
  assert.equal(snapshot.teams[0].played, 1);
  assert.equal(snapshot.teams[0].losses, 1);
  assert.equal(player(snapshot, ids[6]).gouji.played, 1);
  assert.equal(player(snapshot, ids[0]).gouji.played, 1);
  assert.equal(player(snapshot, ids[0]).gouji.playedRounds, 2);
});

test("固定三人组合座位顺序无关；同胜率并列且不按场次破坏名次", () => {
  const { db, gouji } = fixture();
  group(gouji, [goujiRound(randomUUID(), ids.slice(0, 6), 5, -5)]);
  group(gouji, [goujiRound(randomUUID(), [ids[2], ids[0], ids[1], ids[5], ids[3], ids[4]], 5, -5)]);
  const snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(snapshot.teams.length, 2);
  const winner = snapshot.teams.find(team => team.playerIds.includes(ids[0]))!;
  assert.equal(winner.played, 2);
  const ranked = rankBy([{ key: "one", played: 1, wins: 1, draws: 0, losses: 0 },
    { key: "two", played: 2, wins: 2, draws: 0, losses: 0 },
    { key: "three", played: 1, wins: 0, draws: 1, losses: 0 }], compareWinRate, row => row.key);
  assert.deepEqual(ranked.map(row => row.rank), [1, 1, 3]);
  assert.equal(foldedWinRate(ranked[2].value), 50);
});

test("修订、撤销及导入恢复直接重算，不读取旧修订副本", () => {
  const { db, gouji } = fixture();
  const round = baoRound(ids.slice(0, 5), "royal", ids[0], ids[1], 2);
  db.rounds.push(round);
  const groupId = randomUUID(), gj = goujiRound(groupId);
  group(gouji, [gj]);
  gj.revisions.push({ at: now, reason: "旧分", previous: { input: gj.input,
    result: { ...gj.result, playerScores: { ...gj.result.playerScores, [ids[0]]: 1000 } },
    playerNames: gj.playerNames } });
  gj.result.playerScores[ids[0]] = 9;
  let snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[0]).gouji.points, 9);
  round.revokedAt = now;
  snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(player(snapshot, ids[0]).baohuang.played, 0);
  const restored = buildRankingSnapshot(JSON.parse(JSON.stringify(db)), JSON.parse(JSON.stringify(gouji)));
  assert.deepEqual(restored, snapshot);
});

test("同名玩家保持独立 ID；无法可靠确认结果的保皇历史排除并计数", () => {
  const { db, gouji } = fixture();
  db.players[0].name = "同名"; db.players[1].name = "同名";
  const valid = baoRound(ids.slice(0, 5));
  const invalid = baoRound(ids.slice(0, 5));
  invalid.outcome = "unknown" as Round["outcome"];
  db.rounds.push(valid, invalid);
  const snapshot = buildRankingSnapshot(db, gouji);
  assert.equal(snapshot.omittedBaohuangRounds, 1);
  assert.equal(snapshot.players.length, 5);
  assert.equal(player(snapshot, ids[0]).baohuang.played, 1);
  assert.equal(player(snapshot, ids[1]).baohuang.played, 1);
});

test("固定团队平局按半胜折算，两个联邦各计一组", () => {
  const { db, gouji } = fixture();
  group(gouji, [goujiRound(randomUUID(), ids.slice(0, 6), 0, 0)]);
  const teams = buildRankingSnapshot(db, gouji).teams;
  assert.equal(teams.length, 2);
  assert.ok(teams.every(team => team.played === 1 && team.draws === 1 && foldedWinRate(team) === 50));
});
