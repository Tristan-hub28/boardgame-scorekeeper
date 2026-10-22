import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyCommand } from "../server/commands";
import { assertCsrf, assertOrigin, createPasswordHash, verifyPassword, sessionCookie } from "../server/auth";
import { handleCommand, handleData, handleSession } from "../server/http";
import { emptyDatabase } from "../src/domain/store";
import { calculate } from "../src/domain/rules";
import type { Scheme } from "../src/domain/types";

const scheme = (): Scheme => ({
  id: randomUUID(), version: 1, name: "测试方案", gameType: "baohuang", createdAt: new Date().toISOString(),
  base: {
    royal: { emperor: 3, guard: 3, civilian: -2 },
    draw: { emperor: 0, guard: 0, civilian: 0 },
    civilian: { emperor: -3, guard: -3, civilian: 2 },
  },
  bonuses: [0, 0, 0, 0, 0],
  adjustments: { emperor: 0, guard: 0, civilian: 0 }, multiplier: 1,
});

test("服务端业务命令重新计算对局并保留历史修订及撤销", () => {
  const db = emptyDatabase();
  const s = scheme();
  applyCommand(db, { action: "scheme.add", payload: { scheme: s } });
  const ids = ["甲", "乙", "丙", "丁", "戊"].map((name) =>
    applyCommand(db, { action: "player.add", payload: { name } }).entityId!);
  const roomId = applyCommand(db, { action: "room.create", payload: {
    name: "本场", playerIds: ids, scheme: { id: s.id, version: 1 }, mode: "standard",
  } }).entityId!;
  const roundId = applyCommand(db, { action: "round.save", payload: {
    roomId, input: { emperorId: ids[0], guardId: ids[1], order: ids, adjustmentReason: "",
      outcome: "civilian", autoScores: Object.fromEntries(ids.map((id) => [id, 999])) },
  } }).entityId!;
  assert.equal(db.rounds[0].outcome, "royal");
  assert.deepEqual(db.rounds[0].autoScores, calculate(ids, ids[0], ids[1], ids, s, "standard").autoScores);
  const newOrder = [ids[1], ids[0], ...ids.slice(2)];
  applyCommand(db, { action: "round.save", payload: {
    roomId, roundId, input: { emperorId: ids[0], guardId: ids[1], order: newOrder,
      adjustmentReason: "", editReason: "修正名次" },
  } });
  assert.equal(db.rounds[0].revisions.length, 1);
  assert.deepEqual(db.rounds[0].revisions[0].previous.order, ids);
  assert.deepEqual(db.rounds[0].order, newOrder);
  applyCommand(db, { action: "round.revoke", payload: { roundId, reason: "误记" } });
  assert.ok(db.rounds[0].revokedAt);
  assert.throws(() => applyCommand(db, { action: "round.save", payload: {
    roomId, roundId, input: { emperorId: ids[0], guardId: ids[1], order: ids,
      adjustmentReason: "", editReason: "再修改" },
  } }), /已撤销/);
});

test("服务端拒绝无效名单、缺少改分原因和伪造计算结果", () => {
  const db = emptyDatabase();
  const s = scheme();
  applyCommand(db, { action: "scheme.add", payload: { scheme: s } });
  const ids = ["A", "B", "C", "D", "E"].map((name) =>
    applyCommand(db, { action: "player.add", payload: { name } }).entityId!);
  assert.throws(() => applyCommand(db, { action: "room.create", payload: {
    name: "非法名单", playerIds: [ids[0], ids[0], ...ids.slice(2)],
    scheme: { id: s.id, version: 1 }, mode: "standard",
  } }), /五位不同/);
  const roomId = applyCommand(db, { action: "room.create", payload: {
    name: "本场", playerIds: ids, scheme: { id: s.id, version: 1 }, mode: "standard",
  } }).entityId!;
  assert.throws(() => applyCommand(db, { action: "round.save", payload: {
    roomId, input: { emperorId: ids[0], guardId: ids[1], order: ids,
      finalScores: Object.fromEntries(ids.map((id) => [id, 999])), adjustmentReason: "" },
  } }), /手动改分/);
  assert.equal(db.rounds.length, 0);
});

test("scrypt 密码哈希正确验证且随机盐不同", async () => {
  const a = await createPasswordHash("correct horse battery staple");
  const b = await createPasswordHash("correct horse battery staple");
  assert.notEqual(a, b);
  assert.equal(await verifyPassword("correct horse battery staple", a), true);
  assert.equal(await verifyPassword("incorrect horse battery staple", a), false);
});

test("来源和 CSRF 必须匹配，未登录 API 拒绝读取及写入", async () => {
  process.env.APP_ORIGIN = "https://scorekeeper.example.test";
  const same = new Request("https://scorekeeper.example.test/api/command", {
    method: "POST", headers: { origin: "https://scorekeeper.example.test", "x-csrf-token": "a".repeat(64) },
  });
  assert.doesNotThrow(() => assertOrigin(same));
  assert.doesNotThrow(() => assertCsrf(same, { token: "x", csrfToken: "a".repeat(64), expiresAt: "" }));
  assert.throws(() => assertCsrf(same, { token: "x", csrfToken: "b".repeat(64), expiresAt: "" }), /CSRF/);
  const cross = new Request("https://scorekeeper.example.test/api/command", {
    method: "POST", headers: { origin: "https://evil.example.test" },
  });
  assert.throws(() => assertOrigin(cross), /来源/);
  assert.match(sessionCookie("x"), /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await handleSession(new Request("https://scorekeeper.example.test/api/auth/session"))).status, 401);
  assert.equal((await handleData(new Request("https://scorekeeper.example.test/api/data"))).status, 401);
  assert.equal((await handleCommand(same)).status, 401);
});
