// Isolated UI flow: API responses are held in memory; no cloud database is used.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { emptyDatabase } from "../src/domain/store.ts";
import { defaultScheme, calculateRound, settleGroup } from "../src/games/gouji/core/rules.ts";

const origin = "http://127.0.0.1:5178";
const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-gouji-${process.pid}`,
  server: { host: "127.0.0.1", port: 5178, strictPort: true } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: "scorekeeper_session", value: "gouji-test", url: origin }]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const ids = Array.from({ length: 6 }, () => randomUUID());
  const players = ids.map((id, i) => ({ id, name: `玩家${i + 1}`, active: true, createdAt: "2026-10-25T00:00:00.000Z" }));
  const participants = ids.map((playerId, i) => ({ playerId, federation: i < 3 ? "a" : "b" }));
  const scheme = defaultScheme("00000000-0000-4000-8000-000000000150", "2026-10-25T00:00:00.000Z");
  const opponentScheme = { ...scheme, id: randomUUID(), name: "对头结算", openingMode: "opponents" };
  const roomId = randomUUID(), groupId = randomUUID(), opponentRoomId = randomUUID(), opponentGroupId = randomUUID();
  const state = { revision: 0, players, schemes: [scheme, opponentScheme], rooms: [{ id: roomId, name: "浏览器够级房间",
    status: "active", createdAt: "2026-10-25T00:00:00.000Z", scheme, regularCount: 1,
    lineups: [{ version: 1, groupNumber: 1, changedAt: "2026-10-25T00:00:00.000Z", participants }] },
    { id: opponentRoomId, name: "对头结果房间", status: "active", createdAt: "2026-10-25T00:00:00.000Z",
      scheme: opponentScheme, regularCount: 1,
      lineups: [{ version: 1, groupNumber: 1, changedAt: "2026-10-25T00:00:00.000Z", participants }] }],
    groups: [{ id: groupId, roomId, number: 1, regularCount: 1, scheme,
      result: settleGroup([], 1, "draw"), createdAt: "2026-10-25T00:00:00.000Z",
      updatedAt: "2026-10-25T00:00:00.000Z", revisions: [] },
      { id: opponentGroupId, roomId: opponentRoomId, number: 1, regularCount: 1, scheme: opponentScheme,
        result: settleGroup([], 1, "draw"), createdAt: "2026-10-25T00:00:00.000Z",
        updatedAt: "2026-10-25T00:00:00.000Z", revisions: [] }], rounds: [] };
  const writes = [];
  await context.route(`${origin}/api/**`, route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/session") return json({ authenticated: true, csrfToken: "test-csrf", expiresAt: "2035-01-01T00:00:00.000Z" });
    if (path === "/api/data") return json({ ...emptyDatabase(), revision: state.revision, players });
    if (path === "/api/gouji/data") return json(state);
    if (path === "/api/command" && request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push(body);
      if (body.action !== "gouji.round.save") return json({ error: "UNEXPECTED_ACTION", message: body.action }, 400);
      const input = body.payload.input;
      const targetGroup = state.groups.find(g => g.id === body.payload.groupId);
      const result = calculateRound(input, targetGroup.scheme);
      const roundId = randomUUID();
      state.rounds.push({ id: roundId, groupId: targetGroup.id, kind: "regular", slot: 1, lineupVersion: 1,
        input, result, playerNames: Object.fromEntries(players.map(p => [p.id, p.name])),
        createdAt: "2026-10-25T00:00:00.000Z", updatedAt: "2026-10-25T00:00:00.000Z", rowVersion: 0, revisions: [] });
      targetGroup.result = settleGroup(state.rounds.filter(r => r.groupId === targetGroup.id)
        .map(r => ({ ...r, revoked: false })), 1, "draw");
      state.revision++;
      return json({ revision: state.revision, entityId: roundId });
    }
    return json({ error: "NOT_FOUND" }, 404);
  });
  await page.goto(origin);
  await page.locator(".catalog-game-card").filter({ hasText: "够级" }).click();
  await page.getByRole("heading", { name: "够级", exact: true }).waitFor();
  await page.locator(".gouji-app .room-card").filter({ hasText: "浏览器够级房间" }).click();
  await page.getByRole("button", { name: /第1组/ }).click();
  await page.getByRole("button", { name: "＋ 记录第1局" }).click();
  const buttons = page.locator(".gouji-player-buttons button");
  for (let i = 0; i < 6; i++) await buttons.nth(i).click();
  assert.match(await page.locator(".gouji-ranks").innerText(), /头科.*玩家1.*大落.*玩家6/s);
  await buttons.first().click();
  await page.getByRole("button", { name: "◉ 开点" }).click();
  await page.getByRole("button", { name: /烧牌／反烧成功/ }).click();
  await page.getByRole("button", { name: "核对本局" }).click();
  await page.getByRole("button", { name: "确认本局" }).click();
  await page.getByRole("heading", { name: "甲联邦获胜" }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, "gouji.round.save");
  assert.equal(writes[0].payload.input.events.length, 1);
  assert.equal(writes[0].payload.input.openings[ids[0]], "open");
  await page.getByRole("button", { name: /返回房间/ }).click();
  await page.getByRole("button", { name: /返回够级/ }).click();
  await page.locator(".gouji-app .room-card").filter({ hasText: "对头结果房间" }).click();
  await page.getByRole("button", { name: /第1组/ }).click();
  await page.getByRole("button", { name: "＋ 记录第1局" }).click();
  for (let i = 0; i < 6; i++) await page.locator(".gouji-player-buttons button").nth(i).click();
  const opponentRows = page.locator(".gouji-opponent-row");
  await opponentRows.nth(0).locator("select").nth(1).selectOption("a");
  await opponentRows.nth(1).locator("select").first().selectOption(ids[5]);
  await opponentRows.nth(2).locator("select").first().selectOption(ids[4]);
  await opponentRows.nth(1).locator("select").nth(1).selectOption("b");
  await opponentRows.nth(2).locator("select").nth(1).selectOption("draw");
  await page.getByRole("button", { name: "核对本局" }).click();
  await page.getByRole("button", { name: "确认本局" }).click();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].payload.input.opponentResults.map(row => row.outcome), ["a", "b", "draw"]);
  assert.deepEqual(writes[1].payload.input.openings, {});
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log("PASS: Gouji click-to-rank, final opponent outcomes, special events, preview, save, group settlement and mobile width.");
} finally {
  if (browser) await browser.close();
  await vite.close();
}
