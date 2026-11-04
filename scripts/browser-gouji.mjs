// Isolated UI flow: API responses are held in memory; no cloud database is used.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { emptyDatabase } from "../src/domain/store.ts";
import { defaultScheme, calculateRound, settleGroup } from "../src/games/gouji/core/rules.ts";

const port = Number(process.env.GOUJI_TEST_PORT || 5187);
const origin = `http://127.0.0.1:${port}`;
const captureDir = process.argv[2];
if (captureDir) await mkdir(captureDir, { recursive: true });
const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-gouji-${process.pid}`,
  server: { host: "127.0.0.1", port, strictPort: true } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: "scorekeeper_session", value: "gouji-test", url: origin }]);
  const page = await context.newPage();
  const noOverflow = async label => {
    const { width, pageWidth } = await page.evaluate(() => ({ width: innerWidth,
      pageWidth: document.documentElement.scrollWidth }));
    assert.ok(pageWidth <= width + 1, `${label}: horizontal overflow ${pageWidth} > ${width}`);
  };
  const capture = async (name, fullPage = false) => {
    if (!captureDir) return;
    await page.addStyleTag({ content: ".toast { display: none !important; }" });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(captureDir, name), fullPage });
  };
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
  await page.getByRole("heading", { name: "本组进行中" }).waitFor();
  await noOverflow("PC group");
  await capture("01-group-pc.png", true);
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow("mobile group");
  await capture("02-group-mobile.png", true);
  await page.evaluate(() => {
    const name = "超长房间名称".repeat(18);
    document.querySelector(".gouji-app .page-heading .eyebrow").textContent = name;
    document.querySelector(".gouji-group-facts strong:last-child").textContent = "超长方案说明".repeat(18);
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(`long text group ${width}`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "＋ 记录第1局" }).click();
  const rankButtons = page.locator(".gouji-rank-choice");
  const eventButtons = page.locator(".gouji-event-choice");
  await eventButtons.first().click();
  await page.getByRole("button", { name: "◉ 开点" }).click();
  await page.getByRole("button", { name: "＋ 烧牌成功" }).click();
  await page.getByRole("dialog", { name: /特殊积分/ }).getByRole("button", { name: "完成" }).click();
  assert.match(await page.locator(".gouji-player-card").first().innerText(), /开点.*1 项事件/s);
  assert.match(await page.locator(".gouji-draft-preview").innerText(), /玩家1.*待排名.*\+4/s);
  await eventButtons.first().click();
  await page.getByRole("button", { name: "◉ 开点" }).click();
  assert.match(await page.locator(".gouji-draft-preview").innerText(), /玩家1.*待排名.*\+2/s);
  await page.getByRole("button", { name: "◉ 开点" }).click();
  await page.getByRole("dialog", { name: /特殊积分/ }).getByRole("button", { name: "完成" }).click();
  await page.setViewportSize({ width: 320, height: 700 });
  await noOverflow("narrow mobile event draft before ranks");
  await page.setViewportSize({ width: 1280, height: 900 });
  for (let i = 0; i < 6; i++) await rankButtons.nth(i).click();
  assert.match(await page.locator(".gouji-rank-slots").innerText(), /头科.*玩家1.*大落.*玩家6/s);
  assert.match(await page.locator(".gouji-player-card").first().innerText(), /开点.*1 项事件/s);
  await page.getByRole("button", { name: "↶ 撤销上一步" }).click();
  assert.match(await page.locator(".gouji-player-card").first().innerText(), /开点.*1 项事件/s);
  await rankButtons.nth(5).click();
  await noOverflow("PC round");
  await capture("03-round-pc.png", true);
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow("mobile round");
  await capture("04-round-mobile.png", true);
  const originalRule = await page.locator(".gouji-rule-note").innerText();
  await page.evaluate(() => {
    const nickname = "超长昵称".repeat(24);
    document.querySelector(".gouji-player-name").textContent = nickname;
    document.querySelector(".gouji-rank-slots strong").textContent = nickname;
    document.querySelector(".gouji-rule-note").textContent = "超长方案说明".repeat(24);
  });
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(`long text round ${width}`);
  }
  await page.locator(".gouji-rule-note").evaluate((element, value) => { element.textContent = value; }, originalRule);
  await page.setViewportSize({ width: 1280, height: 900 });
  await eventButtons.first().click();
  assert.equal(await page.getByRole("button", { name: "◉ 开点" }).getAttribute("aria-pressed"), "true");
  await capture("05-special-pc.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow("mobile special");
  await capture("06-special-mobile.png");
  await page.setViewportSize({ width: 320, height: 700 });
  await noOverflow("narrow mobile special");
  await page.setViewportSize({ width: 390, height: 844 });
  const modal = page.getByRole("dialog", { name: /特殊积分/ });
  assert.ok(await modal.evaluate(element => element.scrollHeight <= element.clientHeight ||
    getComputedStyle(element).overflowY === "auto"), "special modal should scroll internally when needed");
  await modal.getByRole("button", { name: "＋ 其他调整" }).click();
  await modal.getByLabel("调整原因").fill("赛后确认的额外分值说明".repeat(10));
  await noOverflow("mobile conditional editor");
  await modal.getByRole("button", { name: "取消" }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await modal.getByRole("button", { name: "完成" }).click();
  assert.equal(await page.locator(".gouji-score-row").count(), 6);
  await page.getByRole("button", { name: "核对本局" }).click();
  assert.equal(await page.locator(".gouji-score-row").count(), 6);
  await capture("07-preview-pc.png", true);
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow("mobile score preview");
  await capture("08-preview-mobile.png", true);
  await page.setViewportSize({ width: 320, height: 700 });
  await noOverflow("narrow mobile score preview");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "确认本局" }).click();
  await page.getByRole("heading", { name: "甲联邦获胜" }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, "gouji.round.save");
  assert.equal(writes[0].payload.input.events.length, 1);
  assert.equal(writes[0].payload.input.openings[ids[0]], "open");
  await page.getByRole("button", { name: /返回房间/ }).click();
  await page.getByRole("button", { name: "本场排行榜" }).click();
  const matchRanking = page.getByRole("dialog", { name: "本场排行榜" });
  await matchRanking.getByRole("button", { name: "按胜率" }).click();
  assert.match(await matchRanking.innerText(), /玩家1/);
  if (await page.getByRole("button", { name: "关闭提示" }).count()) await page.getByRole("button", { name: "关闭提示" }).click();
  for (const width of [320,390,768,1440]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: ranking overflow`);
    await page.screenshot({ path: `test-results/gouji/match-ranking-${width}.png`, fullPage: false });
  }
  await matchRanking.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: /返回够级/ }).click();
  await page.locator(".gouji-app .room-card").filter({ hasText: "对头结果房间" }).click();
  await page.getByRole("button", { name: /第1组/ }).click();
  await page.getByRole("button", { name: "＋ 记录第1局" }).click();
  for (let i = 0; i < 6; i++) await page.locator(".gouji-rank-choice").nth(i).click();
  await page.locator(".gouji-event-choice").nth(1).click();
  await page.getByRole("button", { name: "＋ 烧牌成功" }).click();
  await page.getByRole("dialog", { name: /特殊积分/ }).getByRole("button", { name: "完成" }).click();
  assert.match(await page.locator(".gouji-rank-slots").innerText(), /头科.*玩家1.*大落.*玩家6/s);
  const opponentRows = page.locator(".gouji-opponent-row");
  await opponentRows.nth(0).locator("select").nth(1).selectOption("a");
  await opponentRows.nth(1).locator("select").first().selectOption(ids[5]);
  await opponentRows.nth(2).locator("select").first().selectOption(ids[4]);
  await opponentRows.nth(1).locator("select").nth(1).selectOption("b");
  await opponentRows.nth(2).locator("select").nth(1).selectOption("draw");
  await page.getByRole("button", { name: "核对本局" }).click();
  await page.getByRole("button", { name: "确认本局" }).click();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].payload.input.events.length, 1);
  assert.deepEqual(writes[1].payload.input.opponentResults.map(row => row.outcome), ["a", "b", "draw"]);
  assert.deepEqual(writes[1].payload.input.openings, {});
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log("PASS: Gouji events before ranks, final opponent outcomes, special events, preview, save, group settlement and mobile width.");
} finally {
  if (browser) await browser.close();
  await vite.close();
}
