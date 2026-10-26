import { test } from "node:test";
import assert from "node:assert/strict";
import { assertFive, calculate, judge } from "../src/games/baohuang/core/rules";
import {
  addPlayer,
  changeConfig,
  createRoom,
  emptyDatabase,
  removePlayer,
  replacePlayers,
  revokeRound,
  saveRound,
  statistics,
} from "../src/domain/store";
import { decode, load, persist, STORAGE_KEY } from "./legacy-storage";
import type { Outcome, Scheme } from "../src/domain/types";
import { judgeSolo } from "../src/games/baohuang/core/solo";
import { roleLabel } from "../src/games/baohuang/core/rules";

test("损坏的玩家引用、分数、规则快照与记录结构拒绝载入且保留原始内容", () => {
  const { db, ids, room } = fixture();
  saveRound(db, room.id, input(ids));
  const damaged = [
    (d: typeof db) => {
      d.rooms[0].currentPlayerIds[0] = "missing-player";
    },
    (d: typeof db) => {
      d.rounds[0].autoScores[ids[0]] = 999;
    },
    (d: typeof db) => {
      d.rounds[0].finalScores[ids[0]] = null as unknown as number;
    },
    (d: typeof db) => {
      d.rounds[0].scheme.bonuses = [];
    },
    (d: typeof db) => {
      d.players.push(d.players[0]);
    },
    (d: typeof db) => {
      d.rooms[0].memberships = null as never;
    },
  ];
  for (const corrupt of damaged) {
    const draft = structuredClone(db);
    corrupt(draft);
    const raw = JSON.stringify(draft);
    assert.throws(
      () =>
        load({
          getItem: () => raw,
          setItem: () => {
            assert.fail("must not overwrite damaged data");
          },
        }),
      /记录损坏/,
    );
  }
});
const scheme = (): Scheme => ({
  id: "test-scheme",
  version: 1,
  name: "测试示例，非标准规则",
  gameType: "baohuang",
  createdAt: "2026-10-21T00:00:00Z",
  base: {
    royal: { emperor: 3, guard: 3, civilian: -2 },
    draw: { emperor: 0, guard: 0, civilian: 0 },
    civilian: { emperor: -3, guard: -3, civilian: 2 },
  },
  bonuses: [5, 3, 1, -1, -3],
  adjustments: { emperor: 1, guard: 2, civilian: 0 },
  multiplier: 2,
});
function fixture() {
  const db = emptyDatabase();
  const ids = ["A", "B", "C", "D", "E", "F"].map((n) => addPlayer(db, n).id);
  const s = scheme();
  db.schemes.push(s);
  const room = createRoom(db, "测试房间", ids.slice(0, 5), s, "standard");
  return { db, ids, room, s };
}
function input(ids: string[]) {
  return {
    emperorId: ids[0],
    guardId: ids[1],
    order: ids.slice(0, 5),
    adjustmentReason: "",
  };
}
const table: (Outcome | null)[][] = [
  [null, "royal", "royal", "royal", "draw"],
  ["royal", null, "royal", "draw", "civilian"],
  ["royal", "royal", null, "civilian", "civilian"],
  ["royal", "draw", "civilian", null, "civilian"],
  ["draw", "civilian", "civilian", "civilian", null],
];
for (let e = 1; e <= 5; e++)
  for (let g = 1; g <= 5; g++) {
    const expected = table[e - 1][g - 1];
    if (expected)
      test(`20 种规则表：皇帝 ${e} / 侍卫 ${g} → ${expected}`, () =>
        assert.equal(judge(e, g), expected));
  }
test("普通规则拒绝同名次，名单去重；未配独保分时拒绝同身份结算", () => {
  for (const n of [0, 6, NaN, 1.5]) assert.throws(() => judge(n, 2));
  for (let n = 1; n <= 5; n++) assert.throws(() => judge(n, n));
  assert.throws(() => assertFive(["a", "b", "c", "d", "a"]));
  assert.throws(() => assertFive(["a", "b"]));
  const { db, ids, room, s } = fixture();
  assert.throws(() =>
    createRoom(
      db,
      "invalid",
      [ids[0], ids[0], ...ids.slice(2, 5)],
      s,
      "standard",
    ),
  );
  assert.throws(() =>
    saveRound(db, room.id, { ...input(ids), guardId: ids[0] }),
  );
  assert.throws(() =>
    saveRound(db, room.id, { ...input(ids), order: ids.slice(1) }),
  );
  assert.throws(() =>
    saveRound(db, room.id, { ...input(ids), guardId: "missing-player" }),
  );
});

function soloScheme(): Scheme {
  return {
    ...scheme(),
    solo: {
      base: {
        royal: { emperor: 8, civilian: -2 },
        draw: { emperor: 0, civilian: 0 },
        civilian: { emperor: -8, civilian: 2 },
      },
      adjustments: { emperor: 1, civilian: -0.5 },
    },
  };
}

for (const [index, expected] of (
  ["royal", "draw", "civilian", "civilian", "civilian"] as const
).entries()) {
  test(`独保第 ${index + 1} 名 → ${expected}，五人独立计分与胜负`, () => {
    const { db, room, ids } = fixture();
    room.scheme = soloScheme();
    const order = ids.slice(1, 5);
    order.splice(index, 0, ids[0]);
    assert.equal(judgeSolo(index + 1), expected);
    const r = saveRound(db, room.id, { ...input(ids), guardId: ids[0], order });
    assert.equal(r.outcome, expected);
    assert.equal(Object.keys(r.finalScores).length, 5);
    assert.equal(
      r.finalScores[ids[0]],
      expected === "royal" ? 8 : expected === "draw" ? 0 : -8,
    );
    assert.equal(
      Object.values(r.finalScores).reduce((a, b) => a + b, 0),
      0,
    );
    for (const stat of statistics(db.rounds, ids.slice(0, 5))) {
      assert.equal(stat.played, 1);
      assert.equal(stat.draws, expected === "draw" ? 1 : 0);
      const won =
        expected !== "draw" &&
        (stat.playerId === ids[0]) === (expected === "royal");
      assert.equal(stat.wins, won ? 1 : 0);
      assert.equal(stat.losses, expected !== "draw" && !won ? 1 : 0);
    }
  });
}

test("独保独立配置不会影响普通分；综合模式名次和倍率只算一次", () => {
  const { ids } = fixture();
  const s = soloScheme();
  const solo = calculate(
    ids.slice(0, 5),
    ids[0],
    ids[0],
    ids.slice(0, 5),
    s,
    "combined",
  );
  assert.deepEqual(
    ids.slice(0, 5).map((id) => solo.autoScores[id]),
    [28, 1, -3, -7, -11],
  );
  const normal = calculate(
    ids.slice(0, 5),
    ids[0],
    ids[1],
    ids.slice(0, 5),
    s,
    "combined",
  );
  assert.deepEqual(
    ids.slice(0, 5).map((id) => normal.autoScores[id]),
    [18, 16, -2, -6, -10],
  );
  assert.equal(roleLabel(ids[0], ids[0], ids[0]), "独保（皇帝兼侍卫）");
  assert.equal(roleLabel(ids[1], ids[0], ids[0]), "平民");
});

test("缺失或不完整独保配置不得伪造积分，独保名次与五人名单仍须有效", () => {
  const { db, room, ids } = fixture();
  assert.throws(
    () => saveRound(db, room.id, { ...input(ids), guardId: ids[0] }),
    /尚未配置独保积分/,
  );
  room.scheme = soloScheme();
  room.scheme.solo!.base.draw.civilian = NaN;
  assert.throws(
    () => saveRound(db, room.id, { ...input(ids), guardId: ids[0] }),
    /完整填写/,
  );
  room.scheme = soloScheme();
  assert.throws(() =>
    saveRound(db, room.id, {
      ...input(ids),
      guardId: ids[0],
      order: [ids[0], ids[0], ...ids.slice(2, 5)],
    }),
  );
  assert.equal(db.rounds.length, 0);
  for (const rank of [0, 6, 1.5, NaN]) assert.throws(() => judgeSolo(rank));
});

test("独保历史修改、普通独保互换、手动改分、撤销和刷新恢复", () => {
  const { db, room, ids } = fixture();
  room.scheme = soloScheme();
  const r = saveRound(db, room.id, { ...input(ids), guardId: ids[0] });
  const finalScores = { ...r.finalScores, [ids[0]]: 9 };
  assert.throws(
    () =>
      saveRound(
        db,
        room.id,
        { ...input(ids), guardId: ids[0], finalScores, editReason: "改分" },
        r.id,
      ),
    /改分必须/,
  );
  saveRound(
    db,
    room.id,
    {
      ...input(ids),
      guardId: ids[0],
      finalScores,
      adjustmentReason: "奖励一分",
      editReason: "补奖励",
    },
    r.id,
  );
  assert.equal(r.autoScores[ids[0]], 8);
  assert.equal(r.finalScores[ids[0]], 9);
  saveRound(db, room.id, { ...input(ids), editReason: "改为普通局" }, r.id);
  assert.equal(r.finalScores[ids[0]], 3);
  saveRound(
    db,
    room.id,
    {
      ...input(ids),
      guardId: ids[0],
      order: [ids[1], ids[0], ...ids.slice(2, 5)],
      editReason: "改回独保二科",
    },
    r.id,
  );
  assert.equal(r.outcome, "draw");
  assert.equal(statistics(db.rounds, [ids[0]])[0].draws, 1);
  const next = soloScheme();
  next.version = 2;
  next.solo!.base.royal.emperor = 100;
  changeConfig(db, room.id, next, "combined");
  saveRound(
    db,
    room.id,
    { ...input(ids), guardId: ids[0], editReason: "纠正头科" },
    r.id,
  );
  assert.equal(r.scheme.version, 1);
  assert.equal(r.finalScores[ids[0]], 8);
  assert.equal(r.mode, "standard");
  assert.equal(
    r.revisions[0].previous.emperorId,
    r.revisions[0].previous.guardId,
  );
  revokeRound(db, r.id, "误记");
  assert.equal(statistics(db.rounds, [ids[0]])[0].played, 0);
  assert.deepEqual(decode(JSON.stringify(db)), db);
});

test("旧方案无独保字段可正常载入，启用后历史普通局快照仍兼容", () => {
  const { db, room, ids } = fixture();
  const old = saveRound(db, room.id, input(ids));
  assert.deepEqual(decode(JSON.stringify(db)), db);
  const next = soloScheme();
  next.version = 2;
  db.schemes.push(next);
  changeConfig(db, room.id, next, "standard");
  saveRound(db, room.id, { ...input(ids), guardId: ids[0] });
  assert.equal(old.scheme.solo, undefined);
  assert.equal(old.finalScores[ids[0]], 3);
  assert.deepEqual(decode(JSON.stringify(db)), db);
});
test("标准模式精确基础分，忽略综合参数；三种结果转化为个人胜负平", () => {
  const { db, ids, room } = fixture();
  const r = saveRound(db, room.id, input(ids));
  assert.deepEqual(
    ids.slice(0, 5).map((id) => r.autoScores[id]),
    [3, 3, -2, -2, -2],
  );
  saveRound(db, room.id, {
    ...input(ids),
    order: [ids[0], ids[2], ids[3], ids[4], ids[1]],
  });
  saveRound(db, room.id, {
    ...input(ids),
    order: [ids[2], ids[3], ids[4], ids[0], ids[1]],
  });
  for (const s of statistics(db.rounds, ids.slice(0, 5)))
    assert.deepEqual(
      [s.played, s.wins, s.losses, s.draws, s.winRate, s.points],
      [3, 1, 1, 1, 50, 0],
    );
});
test("综合模式计算基础、名次、角色特殊调整和倍率", () => {
  const { ids, s } = fixture();
  const result = calculate(
    ids.slice(0, 5),
    ids[0],
    ids[1],
    ids.slice(0, 5),
    s,
    "combined",
  );
  assert.deepEqual(
    ids.slice(0, 5).map((id) => result.autoScores[id]),
    [18, 16, -2, -6, -10],
  );
});
test("小数分值保留两位；非零和允许保存", () => {
  const { db, ids, room } = fixture();
  room.scheme.base.royal.emperor = 0.333;
  const r = saveRound(db, room.id, input(ids));
  assert.equal(r.autoScores[ids[0]], 0.33);
  assert.notEqual(
    Object.values(r.finalScores).reduce((a, b) => a + b, 0),
    0,
  );
});
test("不完整积分方案拒绝结算，禁止伪造零分", () => {
  const { db, ids, room } = fixture();
  room.scheme.base.draw.guard = undefined as unknown as number;
  assert.throws(() => saveRound(db, room.id, input(ids)), /完整填写/);
  assert.equal(db.rounds.length, 0);
  room.scheme = scheme();
  room.scheme.multiplier = 0;
  assert.throws(() => saveRound(db, room.id, input(ids)));
});
test("手动改分必须有原因；保存自动分和最终分，胜负不随改分改变", () => {
  const { db, ids, room } = fixture();
  const scores = Object.fromEntries(ids.slice(0, 5).map((id) => [id, 9]));
  assert.throws(
    () => saveRound(db, room.id, { ...input(ids), finalScores: scores }),
    /原因/,
  );
  const r = saveRound(db, room.id, {
    ...input(ids),
    finalScores: scores,
    adjustmentReason: "大家同意的奖励",
  });
  assert.equal(r.autoScores[ids[0]], 3);
  assert.equal(r.finalScores[ids[0]], 9);
  assert.equal(r.adjustmentReason, "大家同意的奖励");
  assert.equal(statistics(db.rounds, [ids[2]])[0].losses, 1);
  assert.throws(() =>
    saveRound(db, room.id, {
      ...input(ids),
      finalScores: { ...scores, [ids[0]]: NaN },
      adjustmentReason: "无效分",
    }),
  );
});
test("切换模式与方案只影响后续；修改旧局仍沿用旧版本", () => {
  const { db, ids, room } = fixture();
  const first = saveRound(db, room.id, input(ids));
  const next = scheme();
  next.version = 2;
  next.base.royal.emperor = 10;
  changeConfig(db, room.id, next, "combined");
  next.base.royal.emperor = 100;
  const second = saveRound(db, room.id, input(ids));
  assert.equal(first.scheme.version, 1);
  assert.equal(first.finalScores[ids[0]], 3);
  assert.equal(second.finalScores[ids[0]], 32);
  const edited = saveRound(
    db,
    room.id,
    { ...input(ids), editReason: "校正旧局" },
    first.id,
  );
  assert.equal(edited.mode, "standard");
  assert.equal(edited.scheme.version, 1);
  assert.equal(edited.finalScores[ids[0]], 3);
});
test("中途换人不转移积分，重新加入继续累计，历史名单不变", () => {
  const { db, ids, room } = fixture();
  const first = saveRound(db, room.id, input(ids));
  const newIds = [...ids.slice(0, 4), ids[5]];
  replacePlayers(db, room.id, newIds);
  saveRound(db, room.id, input(newIds));
  let stats = statistics(db.rounds, ids);
  assert.equal(stats.find((s) => s.playerId === ids[4])!.played, 1);
  assert.equal(stats.find((s) => s.playerId === ids[5])!.played, 1);
  assert.equal(stats.find((s) => s.playerId === ids[0])!.played, 2);
  assert.ok(first.playerIds.includes(ids[4]));
  replacePlayers(db, room.id, ids.slice(0, 5));
  saveRound(db, room.id, input(ids));
  stats = statistics(db.rounds, ids);
  assert.equal(stats.find((s) => s.playerId === ids[4])!.points, -4);
  assert.equal(stats.find((s) => s.playerId === ids[5])!.points, -2);
  assert.equal(room.memberships.length, 3);
});
test("修改与撤销重新计算排行榜，保留原始记录和撤销原因", () => {
  const { db, ids, room } = fixture();
  const r = saveRound(db, room.id, input(ids));
  assert.throws(() => saveRound(db, room.id, input(ids), r.id), /原因/);
  saveRound(
    db,
    room.id,
    {
      ...input(ids),
      order: [ids[2], ids[3], ids[4], ids[0], ids[1]],
      editReason: "名次录反",
    },
    r.id,
  );
  assert.equal(r.revisions.length, 1);
  assert.equal(r.revisions[0].previous.finalScores[ids[0]], 3);
  assert.equal(statistics(db.rounds, [ids[0]])[0].points, -3);
  revokeRound(db, r.id, "误记一局");
  assert.equal(db.rounds.length, 1);
  assert.equal(r.revokeReason, "误记一局");
  assert.equal(statistics(db.rounds, [ids[0]])[0].played, 0);
  assert.equal(r.finalScores[ids[0]], -3);
  assert.throws(() =>
    saveRound(db, room.id, { ...input(ids), editReason: "重改" }, r.id),
  );
  assert.throws(() => revokeRound(db, r.id, "再次撤销"));
  assert.equal(saveRound(db, room.id, input(ids)).number, 2);
});
test("同昵称不同 ID；跨房间个人统计只累计实际参与的对局", () => {
  const { db, ids, room, s } = fixture();
  const duplicate = addPlayer(db, "A");
  assert.notEqual(duplicate.id, ids[0]);
  saveRound(db, room.id, input(ids));
  const other = createRoom(db, "另一房间", ids.slice(0, 5), s, "standard");
  saveRound(db, other.id, input(ids));
  assert.equal(statistics(db.rounds, [ids[0]])[0].points, 6);
  assert.equal(statistics(db.rounds, [duplicate.id])[0].played, 0);
  db.players[0].name = "新昵称";
  assert.equal(statistics(db.rounds, [ids[0]])[0].played, 2);
  assert.equal(db.rounds[0].playerNames[ids[0]], "A");
});
test("生命周期限制，关闭页面不改变状态；历史纠错仍可用于结束房间", () => {
  const { db, ids, room, s } = fixture();
  const r = saveRound(db, room.id, input(ids));
  room.status = "paused";
  assert.throws(() => saveRound(db, room.id, input(ids)));
  room.status = "active";
  saveRound(db, room.id, input(ids));
  room.status = "ended";
  assert.throws(() => saveRound(db, room.id, input(ids)));
  assert.throws(() => replacePlayers(db, room.id, ids.slice(0, 5)));
  assert.throws(() => changeConfig(db, room.id, s, "combined"));
  saveRound(db, room.id, { ...input(ids), editReason: "结算后纠错" }, r.id);
});
test("玩家删除、停用和未结束房间保护", () => {
  const { db, ids, room } = fixture();
  assert.throws(() => removePlayer(db, ids[0]), /先/);
  removePlayer(db, ids[5]);
  assert.equal(db.players.length, 5);
  room.status = "ended";
  removePlayer(db, ids[0]);
  assert.equal(db.players.length, 5);
  assert.equal(db.players[0].active, false);
});
test("持久化刷新恢复全量数据，包括版本、修订、换人与撤销", () => {
  const { db, ids, room } = fixture();
  const r = saveRound(db, room.id, input(ids));
  saveRound(db, room.id, { ...input(ids), editReason: "检查修改历史" }, r.id);
  replacePlayers(db, room.id, [...ids.slice(0, 4), ids[5]]);
  revokeRound(db, r.id, "检查撤销");
  const values = new Map<string, string>();
  const port = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  persist(port, db, 0);
  const restored = load(port);
  assert.deepEqual(restored, db);
  assert.equal(restored.rooms[0].status, "active");
  assert.equal(restored.rounds[0].revisions.length, 1);
  assert.equal(restored.rounds[0].revokeReason, "检查撤销");
});
test("并发标签页冲突和存储失败均显式报错，不覆盖数据", () => {
  const db = emptyDatabase();
  const values = new Map<string, string>();
  const port = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
  };
  persist(port, db, 0);
  const saved = values.get(STORAGE_KEY);
  assert.throws(() => persist(port, emptyDatabase(), 0), /另一标签页/);
  assert.equal(values.get(STORAGE_KEY), saved);
  assert.throws(
    () =>
      persist(
        {
          getItem: () => null,
          setItem: () => {
            throw new Error("QuotaExceeded");
          },
        },
        emptyDatabase(),
        0,
      ),
    /保存失败/,
  );
  assert.throws(() => decode("{broken"));
  assert.throws(() => decode('{"schemaVersion":2}'));
  assert.deepEqual(
    load({ getItem: () => null, setItem: () => {} }),
    emptyDatabase(),
  );
});
