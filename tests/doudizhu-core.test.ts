import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FACTORS, DEFAULT_RULES, replay, settle, validateInput, validatePlayers,
  type RoundEntry, type RoundInput, type Rules } from "../src/games/doudizhu/core";

const players: [string,string,string] = ["landlord", "farmerA", "farmerB"];
const advanced = (): Rules => { const rules = structuredClone(DEFAULT_RULES); rules.advanced.enabled = true; return rules; };
const input = (winner: RoundInput["winner"] = "landlord", factors = DEFAULT_FACTORS): RoundInput =>
  ({ players, landlordId: players[0], winner, factors: structuredClone(factors) });
const scores = (result: ReturnType<typeof settle>) => players.map(id => result.points[id]);

test("base scoring is zero sum for landlord and farmers, including negative balances", () => {
  assert.deepEqual(scores(settle("one", input(), DEFAULT_RULES)), [2,-1,-1]);
  const rules = structuredClone(DEFAULT_RULES); rules.baseScore = 2;
  assert.deepEqual(scores(settle("two", input(), rules)), [4,-2,-2]);
  assert.deepEqual(scores(settle("three", input("farmers"), rules)), [-4,2,2]);
  for (const winner of ["landlord", "farmers"] as const)
    assert.equal(Object.values(settle(winner, input(winner), rules).points).reduce((a,b) => a+b, 0), 0);
});
test("advanced bid, bombs, rocket, spring and anti spring multiply only when enabled", () => {
  const rules = advanced(); rules.baseScore = 2;
  assert.deepEqual(scores(settle("bomb", input("landlord", { ...DEFAULT_FACTORS, bombs: 1 }), rules)), [8,-4,-4]);
  assert.deepEqual(scores(settle("bid", input("landlord", { ...DEFAULT_FACTORS, bid: 3 }), rules)), [12,-6,-6]);
  assert.deepEqual(scores(settle("spring", input("landlord", { ...DEFAULT_FACTORS, bombs: 1, spring: "spring" }), rules)), [16,-8,-8]);
  assert.deepEqual(scores(settle("anti", input("farmers", { ...DEFAULT_FACTORS, bombs: 2, spring: "antiSpring" }), rules)), [-32,16,16]);
  assert.deepEqual(scores(settle("rocket", input("landlord", { ...DEFAULT_FACTORS, rocket: true }), rules)), [8,-4,-4]);
  assert.equal(settle("plain", input(), rules).multiplier, 1);
  rules.advanced.enabled = false;
  assert.equal(settle("off", input("landlord", { bid: 3, bombs: 2, rocket: true, spring: "spring" }), rules).multiplier, 1);
});
test("invalid players, factors, disabled options and impossible spring are rejected", () => {
  assert.throws(() => validatePlayers(["a", "a", "b"]));
  assert.throws(() => validateInput(input("farmers", { ...DEFAULT_FACTORS, spring: "spring" }), advanced()));
  assert.throws(() => validateInput(input("landlord", { ...DEFAULT_FACTORS, bombs: -1 }), advanced()));
  assert.throws(() => validateInput(input("landlord", { ...DEFAULT_FACTORS, bid: 4 as 3 }), advanced()));
  const rules = advanced(); rules.advanced.allowed.rocket = false;
  assert.throws(() => validateInput(input("landlord", { ...DEFAULT_FACTORS, rocket: true }), rules));
  rules.advanced.allowed.rocket = true;
  rules.baseScore = 10000;
  assert.throws(() => settle("large", input("landlord", { bid: 3, bombs: 10, rocket: true, spring: "spring" }), rules));
});
test("changing landlord works and historical edits or revocation recalculate totals", () => {
  const rules = structuredClone(DEFAULT_RULES);
  const first: RoundEntry = { id: "first", input: input(), rules };
  const second: RoundEntry = { id: "second", input: { ...input("farmers"), landlordId: players[1] }, rules };
  assert.deepEqual(replay([first, second]).totals, { landlord: 3, farmerA: -3, farmerB: 0 });
  assert.deepEqual(replay([{ ...first, input: input("farmers") }, second]).totals, { landlord: -1, farmerA: -1, farmerB: 2 });
  assert.deepEqual(replay([{ ...first, revoked: true }, second]).totals, { landlord: 1, farmerA: -2, farmerB: 1 });
  const newer = structuredClone(rules); newer.baseScore = 10; newer.version = 2;
  assert.deepEqual(replay([first]).totals, replay([{ ...first, rules }]).totals);
  assert.notDeepEqual(replay([first]).totals, replay([{ ...first, rules: newer }]).totals);
});
