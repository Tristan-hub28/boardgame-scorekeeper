import test from "node:test";
import assert from "node:assert/strict";
import { calculateRound, defaultScheme, settleGroup } from "../src/games/gouji/core/rules";
import type { GroupRound, RoundInput } from "../src/games/gouji/core/types";

const scheme = defaultScheme("scheme-1", "2026-10-25T00:00:00.000Z");
const input = (): RoundInput => ({
  participants: [
    { playerId: "a1", federation: "a" }, { playerId: "a2", federation: "a" },
    { playerId: "a3", federation: "a" }, { playerId: "b1", federation: "b" },
    { playerId: "b2", federation: "b" }, { playerId: "b3", federation: "b" },
  ],
  order: ["a1", "b1", "a2", "b2", "a3", "b3"],
  openings: {}, events: [],
});
const groupRound = (id: string, slot: number, roundInput: RoundInput, kind: "regular" | "extra" = "regular"): GroupRound =>
  ({ id, slot, kind, revoked: false, input: roundInput, result: calculateRound(roundInput, scheme) });

test("six distinct ranks belong to actual participants and score each federation", () => {
  const result = calculateRound(input(), scheme);
  assert.deepEqual(result.playerScores, { a1: 4, a2: 0, a3: -2, b1: 2, b2: 0, b3: -4 });
  assert.deepEqual(result.federationScores, { a: 2, b: -2 });
  const duplicate = input(); duplicate.order[1] = "a1";
  assert.throws(() => calculateRound(duplicate, scheme));
});

test("opening, repeated specials and final successful counterburn have one recipient", () => {
  const game = input();
  game.openings = { a1: "open", b1: "unopened" };
  game.events = [
    { type: "burn", playerId: "a1", counterLevel: 2 },
    { type: "muff", playerId: "a1" }, { type: "muff", playerId: "a1" },
    { type: "muffled", playerId: "b1" },
  ];
  const result = calculateRound(game, scheme);
  assert.equal(result.playerScores.a1, 16);
  assert.equal(result.playerScores.b1, 0);
  assert.equal(result.details.a1.filter(part => part.type === "burn").length, 1);
  assert.equal(result.details.b1.filter(part => part.type === "rank")[0].points, 2);
});

test("transfer mode debits the explicit opposing player", () => {
  const game = input();
  const transfer = { ...scheme, burnMode: "transfer" as const, muffMode: "transfer" as const };
  game.events = [
    { type: "burn", playerId: "a1", counterLevel: 1, targetId: "b1" },
    { type: "muff", playerId: "a1", targetId: "b1" },
  ];
  const result = calculateRound(game, transfer);
  assert.equal(result.playerScores.a1, 10);
  assert.equal(result.playerScores.b1, -4);
  game.events[0] = { type: "burn", playerId: "a1", counterLevel: 1, targetId: "a2" };
  assert.throws(() => calculateRound(game, transfer));
});

test("opponent scoring uses three explicitly recorded final results", () => {
  const game = input();
  const opponent = { ...scheme, openingMode: "opponents" as const };
  game.opponentResults = [
    { aId: "a1", bId: "b1", outcome: "a" },
    { aId: "a2", bId: "b2", outcome: "draw" },
    { aId: "a3", bId: "b3", outcome: "b" },
  ];
  const result = calculateRound(game, opponent);
  assert.equal(result.playerScores.a1, 6);
  assert.equal(result.playerScores.b1, 0);
  assert.equal(result.playerScores.a2, 0);
  assert.equal(result.playerScores.b2, 0);
  assert.equal(result.playerScores.b3, -2);
  game.opponentResults[0] = { aId: "a1", bId: "b2", outcome: "a" };
  assert.throws(() => calculateRound(game, opponent));
});

test("circle three households replaces the three rank total; positive mode clamps individuals", () => {
  const game = input(); game.order = ["a1", "a2", "a3", "b1", "b2", "b3"];
  const result = calculateRound(game, scheme);
  assert.equal(result.circleFederation, "a");
  assert.deepEqual([result.playerScores.a1, result.playerScores.a2, result.playerScores.a3], [6, 4, 2]);
  assert.equal(result.federationScores.a, 12);
  const positive = calculateRound(game, { ...scheme, negativeMode: "positive" });
  assert.deepEqual([positive.playerScores.b1, positive.playerScores.b2, positive.playerScores.b3], [0, 0, 0]);
  assert.equal(positive.federationScores.b, 0);
});

test("group settlement counts every participant once and revocation reopens the group", () => {
  const first = groupRound("1", 1, input());
  const secondInput = input();
  secondInput.participants[1] = { playerId: "a4", federation: "a" };
  secondInput.order[2] = "a4";
  const second = groupRound("2", 2, secondInput);
  const settled = settleGroup([first, second], 2, "draw");
  assert.equal(settled.status, "settled");
  assert.equal(settled.players.length, 7);
  assert.equal(settled.players.filter(p => p.playerId === "a1").length, 1);
  second.revoked = true;
  const reopened = settleGroup([first, second], 2, "draw");
  assert.equal(reopened.status, "in-progress");
  assert.equal(reopened.players.length, 0);
  const crossed = input(); crossed.participants[0].federation = "b"; crossed.participants[3].federation = "a";
  assert.throws(() => settleGroup([first, groupRound("3", 2, crossed)], 2, "draw"));
});

test("extra rounds extend a tied group without multiplying group wins", () => {
  const tied = input();
  tied.order = ["a1", "b1", "a2", "b2", "a3", "b3"];
  const one = groupRound("1", 1, tied);
  const drawScheme = { ...scheme, rankPoints: [0, 0, 0, 0, 0, 0] as typeof scheme.rankPoints };
  one.result = calculateRound(tied, drawScheme);
  assert.equal(settleGroup([one], 1, "extra").status, "in-progress");
  const extraInput = input(); extraInput.order = ["a1", "a2", "a3", "b1", "b2", "b3"];
  const extra = groupRound("2", 1, extraInput, "extra");
  const result = settleGroup([one, extra], 1, "extra");
  assert.equal(result.status, "settled");
  assert.equal(result.outcome, "a");
  assert.equal(result.players.length, 6);
});

test("configured regular group sizes from one through five settle exactly once", () => {
  for (let count = 1; count <= 5; count++) {
    const rounds = Array.from({ length: count }, (_, index) => groupRound(String(index), index + 1, input()));
    assert.equal(settleGroup(rounds.slice(0, -1), count, "draw").status, "in-progress");
    const settled = settleGroup(rounds, count, "draw");
    assert.equal(settled.status, "settled");
    assert.equal(settled.players.length, 6);
    assert.ok(settled.players.every(player => ["win", "loss", "draw"].includes(player.outcome)));
  }
});
