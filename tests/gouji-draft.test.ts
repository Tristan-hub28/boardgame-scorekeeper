import test from "node:test";
import assert from "node:assert/strict";
import { calculateDraftParts } from "../src/games/gouji/core/draft";
import { calculateRound, defaultScheme } from "../src/games/gouji/core/rules";
import type { RoundInput } from "../src/games/gouji/core/types";

const scheme = defaultScheme("scheme", "2026-10-28T00:00:00.000Z");
const ids = ["a1", "a2", "a3", "b1", "b2", "b3"] as const;
const order: RoundInput["order"] = ["a1", "b1", "a2", "b2", "a3", "b3"];
const draft = (): RoundInput => ({ participants: ids.map((playerId, index) => ({ playerId,
  federation: index < 3 ? "a" as const : "b" as const })) as RoundInput["participants"],
  order: ["", "", "", "", "", ""], openings: {}, events: [] });

test("opening can be previewed before any rank, and ranking later preserves it", () => {
  const game = draft(); game.openings.a1 = "open";
  const before = calculateDraftParts(game, scheme);
  assert.equal(before.rank, null);
  assert.equal(before.events.playerScores.a1, 2);
  game.order = [...order];
  const after = calculateDraftParts(game, scheme);
  assert.equal(after.events.playerScores.a1, 2);
  assert.equal(after.rank?.playerScores.a1, 4);
  assert.equal(calculateRound(game, scheme).playerScores.a1, 6);
});
test("rank first then event yields the same final score and neither edit resets the other", () => {
  const first = draft(); first.openings.a1 = "open"; first.order = [...order];
  const second = draft(); second.order = [...order]; second.openings.a1 = "open";
  assert.deepEqual(calculateRound(first, scheme), calculateRound(second, scheme));
  const rankOnly = calculateDraftParts({ ...first, events: [], openings: {} }, scheme).rank;
  first.events.push({ type: "burn", playerId: "b1", counterLevel: 0 });
  assert.deepEqual(calculateDraftParts(first, scheme).rank, rankOnly);
  first.order = ["b1", "a1", "a2", "b2", "a3", "b3"];
  assert.equal(calculateDraftParts(first, scheme).events.playerScores.b1, 2);
  assert.equal(first.events[0].playerId, "b1");
});
test("multiple players, repeated events, edits and removal are counted once", () => {
  const game = draft(); game.openings.a1 = "open"; game.openings.b1 = "unopened";
  game.events.push({ type: "muff", playerId: "a1" }, { type: "muff", playerId: "a1" },
    { type: "burn", playerId: "b2", counterLevel: 1 });
  assert.equal(calculateDraftParts(game, scheme).events.playerScores.a1, 6);
  assert.equal(calculateDraftParts(game, scheme).events.playerScores.b1, -2);
  assert.equal(calculateDraftParts(game, scheme).events.playerScores.b2, 4);
  game.events.splice(0,1);
  assert.equal(calculateDraftParts(game, scheme).events.playerScores.a1, 4);
  game.openings.b1 = undefined;
  assert.equal(calculateDraftParts(game, scheme).events.playerScores.b1, 0);
  game.order = [...order];
  const final = calculateRound(game, scheme);
  for (const id of ids) assert.equal(final.playerScores[id],
    calculateDraftParts(game, scheme).rank!.playerScores[id] + calculateDraftParts(game, scheme).events.playerScores[id]);
});
test("opponent results may remain incomplete while independent events are previewed", () => {
  const game = draft(); const opponent = { ...scheme, openingMode: "opponents" as const };
  game.opponentResults = [
    { aId: "a1", bId: "b1", outcome: "a" },
    { aId: "a2", bId: "b2", outcome: "" as "draw" },
    { aId: "a3", bId: "b3", outcome: "" as "draw" },
  ];
  game.events.push({ type: "burn", playerId: "a2", counterLevel: 0 });
  const preview = calculateDraftParts(game, opponent);
  assert.equal(preview.events.playerScores.a1, 2);
  assert.equal(preview.events.playerScores.a2, 2);
  assert.equal(preview.rank, null);
  assert.throws(() => calculateRound(game, opponent));
  game.opponentResults[1].bId = "";
  assert.equal(calculateDraftParts(game, opponent).events.playerScores.a2, 2);
});
