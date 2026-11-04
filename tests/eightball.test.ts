import assert from "node:assert/strict";
import test from "node:test";
import { addFrame, createMatch, editFrame, nextBreaker, replaceTeam, score, undoFrame, winner } from "../src/games/eightball/core";
import { standings } from "../src/games/eightball/statistics";

const singles = () => createMatch([["a"], ["b"]], 3);
test("抢 N、撤销和历史更正重算", () => {
  let match = singles();
  match = addFrame(match, { winner: 0 }); match = addFrame(match, { winner: 1 });
  assert.deepEqual(score(match), [1, 1]);
  assert.equal(nextBreaker(match), "a");
  match = editFrame(match, match.frames[1].id, { winner: 0 }, "录错胜方");
  assert.deepEqual(score(match), [2, 0]);
  match = undoFrame(match); assert.deepEqual(score(match), [1, 0]);
  match = addFrame(match, { winner: 0 }); match = addFrame(match, { winner: 0 });
  assert.equal(winner(match), 0); assert.throws(() => addFrame(match, { winner: 1 }), /已结束/);
  assert.ok(match.audit.some(a => a.action === "frame.edit" && a.reason === "录错胜方"));
});
test("三种开球规则与未统计技术事件", () => {
  let match = createMatch([["a"], ["b"]], 3, "singles", "quick", "winner");
  match = addFrame(match, { winner: 1 }); assert.equal(nextBreaker(match), "b");
  assert.equal(match.frames[0].breakRun, undefined);
  match = createMatch([["a"], ["b"]], 3, "singles", "pro", "manual");
  assert.throws(() => addFrame(match, { winner: 0 }), /指定开球者/);
  match = addFrame(match, { winner: 0, breaker: "b", fouls: { b: 2 }, breakRun: true });
  assert.deepEqual(score(match), [1, 0]); assert.equal(match.frames[0].breaker, "b");
});
test("换人局数归属，整场胜场不重复分配", () => {
  let match = createMatch([["a"], ["b"]], 2, "rotation");
  match = addFrame(match, { winner: 0 }); match = replaceTeam(match, 0, ["c"]);
  match = addFrame(match, { winner: 0 });
  const rows = standings({ sessions: [{ id: "s", name: "x", createdAt: "now", matches: [match] }] }, "singles");
  assert.equal(rows.find(r => r.key === "a")?.framesWon, 1);
  assert.equal(rows.find(r => r.key === "c")?.framesWon, 1);
  assert.equal(rows.reduce((sum, r) => sum + r.matchWins, 0), 0);
});
test("双打个人和组合分层统计", () => {
  let match = createMatch([["a", "b"], ["c", "d"]], 1, "doubles");
  match = addFrame(match, { winner: 0 });
  const data = { sessions: [{ id: "s", name: "x", createdAt: "now", matches: [match] }] };
  assert.equal(standings(data, "pairs").find(r => r.key === "a+b")?.matchWins, 1);
  assert.equal(standings(data, "doubles").filter(r => r.matchWins === 1).length, 2);
  assert.equal(standings(data, "singles").length, 0);
});
