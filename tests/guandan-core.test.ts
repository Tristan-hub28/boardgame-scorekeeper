import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RULES, replay, validateHand, validateRules, type Entry, type Rules } from "../src/games/guandan/core";
import { guandanStatistics } from "../src/games/guandan/statistics";
import type { GuandanRoom } from "../src/games/guandan/model";

const ids = ["a1", "a2", "b1", "b2"] as const;
const hand = (id: string, order: string[], rules: Rules = DEFAULT_RULES): Entry => ({
  id, kind: "hand", input: { order: order as [string,string,string,string] }, rules,
});
const orders = [
  ["a1", "a2", "b1", "b2"],
  ["a1", "b1", "a2", "b2"],
  ["a1", "b1", "b2", "a2"],
];

test("head player's partner upgrades 3/2/1; opposing level never changes", () => {
  for (const [index, order] of orders.entries()) {
    const actual = replay(ids, [0, 5], [hand("one", order)]);
    assert.deepEqual(actual.levels, [3-index, 5]);
    assert.equal(actual.hands[0].partnerRank, index+2);
    assert.equal(actual.hands[0].actualUpgrade, 3-index);
  }
});
test("A must be played; configured partner ranks decide success and failure", () => {
  const failed = replay(ids, [12, 2], [hand("fail", orders[2])]);
  assert.equal(failed.hands[0].passA, "failure");
  assert.deepEqual(failed.levels, [12, 2]);
  assert.equal(failed.finished, false);
  const success = replay(ids, [12, 2], [hand("pass", orders[1])]);
  assert.equal(success.hands[0].passA, "success");
  assert.equal(success.winner, "a");
  const lostHead = replay(ids, [12, 2], [hand("lost", ["b1", "a1", "b2", "a2"])]);
  assert.equal(lostHead.hands[0].passA, "failure");
  assert.equal(lostHead.hands[0].passATeam, "a");
});
test("custom upgrade, skip policy, match points and difference points stay separate", () => {
  const custom: Rules = structuredClone(DEFAULT_RULES);
  custom.preset = "custom"; custom.upgrades[2] = 5; custom.allowSkip = false;
  custom.match.maxHands = 1; custom.match.pointsEnabled = true;
  custom.match.win = 2; custom.match.draw = 1; custom.match.loss = 0;
  custom.match.differenceTable = [{ min: 0, winner: 13, loser: 13 }, { min: 1, winner: 17, loser: 9 }];
  validateRules(custom);
  const oneStep = replay(ids, [0, 0], [hand("one", orders[0], custom)], custom);
  assert.equal(oneStep.hands[0].upgrade, 1);
  assert.deepEqual(oneStep.matchPoints, [2, 0]);
  assert.deepEqual(oneStep.differencePoints, [17, 9]);
  assert.deepEqual(oneStep.rankingValues, [1, 0]);
  custom.match.ranking = "matchPoints";
  assert.deepEqual(replay(ids, [0, 0], [hand("one", orders[0], custom)], custom).rankingValues, [2, 0]);
  custom.match.ranking = "differencePoints";
  assert.deepEqual(replay(ids, [0, 0], [hand("one", orders[0], custom)], custom).rankingValues, [17, 9]);
  custom.allowSkip = true;
  assert.equal(replay(ids, [0, 0], [hand("one", orders[0], custom)], custom).hands[0].actualUpgrade, 5);
});
test("invalid or duplicated placements and invalid rules are rejected", () => {
  assert.throws(() => validateHand({ order: ["a1", "a1", "b1", "b2"] }, ids));
  assert.throws(() => validateHand({ order: ["a1", "a2", "b1", "x"] }, ids));
  const rules = structuredClone(DEFAULT_RULES); rules.preset = "custom"; rules.upgrades[2] = -1;
  assert.throws(() => validateRules(rules));
});
test("editing an earlier hand or revoking it replays every later level", () => {
  const first = hand("first", orders[0]);
  const second = hand("second", ["b1", "a1", "b2", "a2"]);
  const before = replay(ids, [0, 0], [first, second]);
  assert.deepEqual(before.levels, [3, 2]);
  const edited = replay(ids, [0, 0], [hand("first", orders[2]), second]);
  assert.deepEqual(edited.levels, [1, 2]);
  assert.deepEqual(edited.hands[1].levelsBefore, [1, 0]);
  const revoked = replay(ids, [0, 0], [{ ...first, revoked: true }, second]);
  assert.deepEqual(revoked.levels, [0, 2]);
});
test("stored per-hand rules survive later room rule changes", () => {
  const changed = structuredClone(DEFAULT_RULES); changed.preset = "custom"; changed.upgrades[2] = 6;
  const history = [hand("old", orders[0], DEFAULT_RULES)];
  assert.equal(replay(ids, [0,0], history, changed).hands[0].actualUpgrade, 3);
  changed.match.maxHands = 1;
  assert.equal(replay(ids, [0,0], history, changed).finished, false,
    "changing the room limit must not retroactively finish an old hand");
});
test("personal match statistics stay separate from room-specific team levels", () => {
  const rules = structuredClone(DEFAULT_RULES); rules.preset = "custom"; rules.match.maxHands = 1;
  const result = replay(ids, [0,0], [hand("one", orders[0], rules)], rules);
  const room = { id: "room", lineup: ids, result } as unknown as GuandanRoom;
  const stats = guandanStatistics([room]);
  assert.deepEqual(stats.find(row => row.playerId === "a1")?.wins, 1);
  assert.deepEqual(stats.find(row => row.playerId === "b1")?.losses, 1);
  assert.deepEqual(stats.find(row => row.playerId === "a1")?.upgrades, 3);
  assert.equal("level" in stats[0], false);
});
