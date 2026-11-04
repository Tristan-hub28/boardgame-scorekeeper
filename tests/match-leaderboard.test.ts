import test from "node:test";
import assert from "node:assert/strict";
import { matchWinRate, rankMatchStandings, type MatchStanding } from "../src/modules/match-leaderboard/MatchLeaderboard";

const rows: MatchStanding[] = [
  { playerId: "a", points: 5, played: 2, wins: 1, draws: 1, losses: 0 },
  { playerId: "b", points: 5, played: 4, wins: 3, draws: 0, losses: 1 },
  { playerId: "c", points: -2, played: 0, wins: 0, draws: 0, losses: 0 },
  { playerId: "d", points: 0, played: 2, wins: 0, draws: 0, losses: 2 },
];

test("本场积分并列，负分与零场次保留", () => {
  const ranked = rankMatchStandings(rows, "points");
  assert.deepEqual(ranked.map(item => [item.row.playerId, item.rank]),
    [["a", 1], ["b", 1], ["d", 3], ["c", 4]]);
  assert.equal(matchWinRate(rows[2]), null);
});

test("胜率用精确分数比较，零场次不参与，平局折算半胜", () => {
  const ranked = rankMatchStandings(rows, "rate");
  assert.deepEqual(ranked.map(item => [item.row.playerId, item.rank]),
    [["a", 1], ["b", 1], ["d", 3]]);
  assert.equal(matchWinRate(rows[0]), 75);
});
