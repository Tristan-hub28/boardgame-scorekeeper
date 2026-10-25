import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addPlayer,
  createRoom,
  emptyDatabase,
  revokeRound,
  saveRound,
} from "../src/domain/store";
import {
  rankPlayers,
  rankingMonth,
  rankingRounds,
} from "../src/games/baohuang/core/rankings";
import { decode } from "./legacy-storage";
import type { Scheme } from "../src/domain/types";

function fixture() {
  const db = emptyDatabase();
  const ids = ["甲", "乙", "丙", "丁", "戊", "未上场"].map(
    (n) => addPlayer(db, n).id,
  );
  const scheme: Scheme = {
    id: "rank-test",
    version: 1,
    name: "榜单测试",
    gameType: "baohuang",
    createdAt: "2026-09-01T00:00:00Z",
    base: {
      royal: { emperor: 3, guard: 3, civilian: -2 },
      draw: { emperor: 0, guard: 0, civilian: 0 },
      civilian: { emperor: -3, guard: -3, civilian: 2 },
    },
    bonuses: [0, 0, 0, 0, 0],
    adjustments: { emperor: 0, guard: 0, civilian: 0 },
    multiplier: 1,
    solo: {
      base: {
        royal: { emperor: 8, civilian: -2 },
        draw: { emperor: 0, civilian: 0 },
        civilian: { emperor: -8, civilian: 2 },
      },
      adjustments: { emperor: 0, civilian: 0 },
    },
  };
  db.schemes.push(scheme);
  const room = createRoom(db, "测试房间", ids.slice(0, 5), scheme, "standard");
  const room2 = createRoom(db, "第二房间", ids.slice(0, 5), scheme, "standard");
  const first = saveRound(db, room.id, {
    emperorId: ids[0],
    guardId: ids[1],
    order: ids.slice(0, 5),
    finalScores: Object.fromEntries(
      ids.slice(0, 5).map((id, i) => [id, [5, 20, 5, -5, -25][i]]),
    ),
    adjustmentReason: "榜单测试改分",
  });
  first.createdAt = "2026-09-30T15:59:59Z";
  const second = saveRound(db, room.id, {
    emperorId: ids[2],
    guardId: ids[2],
    order: [ids[0], ids[2], ids[1], ids[3], ids[4]],
    adjustmentReason: "",
  });
  second.createdAt = "2026-09-30T16:00:00Z";
  const third = saveRound(db, room2.id, {
    emperorId: ids[3],
    guardId: ids[4],
    order: [ids[3], ids[4], ...ids.slice(0, 3)],
    finalScores: Object.fromEntries(
      ids.slice(0, 5).map((id, i) => [id, [4, 1, 3, 8, 0][i]]),
    ),
    adjustmentReason: "榜单测试改分",
  });
  third.createdAt = "2026-10-31T16:00:00Z";
  return { db, ids, room, first, second, third };
}

test("总榜跨房间汇总最终分，保留负分，未参与玩家不入榜", () => {
  const { db, ids } = fixture();
  const rows = rankPlayers(db.rounds, "points");
  assert.deepEqual(
    rows.map((r) => r.playerId),
    [ids[1], ids[0], ids[2], ids[3], ids[4]],
  );
  assert.deepEqual(
    rows.map((r) => r.points),
    [21, 9, 8, 3, -25],
  );
  assert.ok(rows.every((r) => r.played === 3));
});

test("月榜北京时间月边界、跨年边界准确，总榜包含所有月份", () => {
  const { db, first, second, third } = fixture();
  assert.equal(rankingMonth(first.createdAt), "2026-09");
  assert.equal(rankingMonth(second.createdAt), "2026-10");
  assert.equal(rankingMonth(third.createdAt), "2026-11");
  assert.equal(rankingMonth("2026-12-31T16:00:00Z"), "2027-01");
  assert.equal(rankingMonth("invalid"), "");
  assert.deepEqual(
    rankingRounds(db.rounds, "2026-10").map((r) => r.id),
    [second.id],
  );
  assert.equal(rankPlayers(db.rounds, "points", "2026-10").length, 5);
  assert.ok(
    rankPlayers(db.rounds, "points", "2026-10").every(
      (r) => r.played === 1 && r.points === 0,
    ),
  );
  assert.deepEqual(rankPlayers(db.rounds, "points", "2020-01"), []);
});

test("登基忠诚按身份统计，与胜负无关；独保两项各一次而场次仅一次", () => {
  const { db, ids } = fixture();
  assert.deepEqual(
    new Set(
      rankPlayers(db.rounds, "emperorCount")
        .filter((r) => r.rank === 1)
        .map((r) => r.playerId),
    ),
    new Set([ids[0], ids[2], ids[3]]),
  );
  assert.deepEqual(
    new Set(
      rankPlayers(db.rounds, "guardCount")
        .filter((r) => r.rank === 1)
        .map((r) => r.playerId),
    ),
    new Set([ids[1], ids[2], ids[4]]),
  );
  const solo = rankPlayers(db.rounds, "guardCount", "2026-10")[0];
  assert.equal(solo.playerId, ids[2]);
  assert.equal(solo.emperorCount, 1);
  assert.equal(solo.guardCount, 1);
  assert.equal(solo.played, 1);
  assert.equal(solo.draws, 1);
});

test("胜率包含平局，实际比例相同并列，未因四舍五入改变名次", () => {
  const { db, ids } = fixture();
  const rows = rankPlayers(db.rounds, "winRate");
  assert.ok(
    rows
      .slice(0, 4)
      .every((r) => r.rank === 1 && r.wins === 1 && r.played === 3),
  );
  assert.equal(rows[4].playerId, ids[2]);
  assert.equal(rows[4].rank, 5);
  // Distinct ratios that both round to 50% in the existing integer stats.
  const sample = db.rounds[0];
  const many = Array.from({ length: 201 }, (_, i) => ({
    ...sample,
    id: `round-${i}`,
    outcome: i < 100 ? ("royal" as const) : ("civilian" as const),
  }));
  const precise = rankPlayers(many, "winRate");
  assert.equal(precise[0].wins, 101);
  assert.equal(precise[0].rank, 1);
  assert.equal(precise.at(-1)!.wins, 100);
  assert.equal(precise.at(-1)!.rank, 4);
});

test("改分、改身份和撤销同步重算，编辑不改变月份，序列化后结果一致", () => {
  const { db, ids, room, first, second } = fixture();
  saveRound(
    db,
    room.id,
    {
      emperorId: ids[1],
      guardId: ids[0],
      order: first.order,
      finalScores: { ...first.finalScores, [ids[0]]: 100 },
      adjustmentReason: "纠正积分",
      editReason: "纠正身份与积分",
    },
    first.id,
  );
  assert.equal(rankPlayers(db.rounds, "points")[0].playerId, ids[0]);
  assert.equal(
    rankPlayers(db.rounds, "emperorCount", "2026-09")[0].playerId,
    ids[1],
  );
  assert.equal(rankingMonth(first.createdAt), "2026-09");
  revokeRound(db, second.id, "重复记录");
  assert.deepEqual(rankPlayers(db.rounds, "guardCount", "2026-10"), []);
  assert.equal(
    rankPlayers(db.rounds, "emperorCount").find((r) => r.playerId === ids[2])!
      .emperorCount,
    0,
  );
  assert.deepEqual(
    rankPlayers(decode(JSON.stringify(db)).rounds, "points"),
    rankPlayers(db.rounds, "points"),
  );
});

test("空榜与停用玩家：无局不入榜，历史有效成绩保留", () => {
  assert.deepEqual(rankPlayers([], "points"), []);
  const { db, ids } = fixture();
  db.players[1].active = false;
  assert.equal(rankPlayers(db.rounds, "points")[0].playerId, ids[1]);
  assert.equal(
    rankPlayers(db.rounds, "points").some((r) => r.playerId === ids[5]),
    false,
  );
});
