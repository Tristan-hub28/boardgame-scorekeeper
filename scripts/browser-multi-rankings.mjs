// Isolated browser QA with the real UI and in-memory authenticated API responses.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { importFixture } from "../tests/import-fixture.ts";
import { addPlayer } from "../src/domain/store.ts";
import { calculate } from "../src/domain/rules.ts";
import { defaultScheme, settleGroup } from "../src/games/gouji/core/rules.ts";

const port = 5191, origin = `http://127.0.0.1:${port}`;
const captureDir = process.argv[2];
if (captureDir) await mkdir(captureDir, { recursive: true });
const db = importFixture().data;
db.players[0].name = "超长昵称测试玩家甲乙丙丁戊己庚辛";
const sixth = addPlayer(db, "第六位队员");
const ids = db.players.slice(0, 6).map(player => player.id);
const baoRound = db.rounds[0];
baoRound.order = [ids[0], ids[3], ids[1], ids[2], ids[4]];
const baoResult = calculate(baoRound.playerIds, baoRound.emperorId, baoRound.guardId,
  baoRound.order, baoRound.scheme, baoRound.mode, baoRound.ruleVersion);
baoRound.outcome = baoResult.outcome;
baoRound.autoScores = baoResult.autoScores;
baoRound.finalScores = { ...baoResult.autoScores };
const scheme = defaultScheme(randomUUID(), "2026-10-26T00:00:00.000Z");
const groupId = randomUUID();
const participants = ids.map((playerId, index) => ({ playerId, federation: index < 3 ? "a" : "b" }));
const round = { id: randomUUID(), groupId, kind: "regular", slot: 1, lineupVersion: 1,
  input: { participants, order: ids, openings: {}, events: [] },
  result: { playerScores: Object.fromEntries(ids.map((id, i) => [id, i < 3 ? 1000000 : -1000000])),
    federationScores: { a: 10, b: -10 }, details: Object.fromEntries(ids.map(id => [id, []])) },
  playerNames: Object.fromEntries(db.players.map(p => [p.id, p.name])),
  createdAt: "2026-10-26T00:00:00.000Z", updatedAt: "2026-10-26T00:00:00.000Z",
  rowVersion: 0, revisions: [] };
const result = settleGroup([{ ...round, revoked: false }], 1, "draw");
const gouji = { revision: db.revision, players: db.players, schemes: [scheme],
  rooms: [], groups: [{ id: groupId, roomId: randomUUID(), number: 1, regularCount: 1, scheme, result,
    createdAt: round.createdAt, updatedAt: round.updatedAt, revisions: [] }], rounds: [round] };
const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-rankings-${process.pid}`,
  server: { host: "127.0.0.1", port, strictPort: true } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: "scorekeeper_session", value: "rankings-test", url: origin }]);
  let delayed = false;
  let fail = false;
  await context.route(`${origin}/api/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/session") return json({ authenticated: true, csrfToken: "test", expiresAt: "2035-01-01T00:00:00Z" });
    if (path === "/api/data") return json(db);
    if (path === "/api/gouji/data") {
      if (delayed) await new Promise(resolve => setTimeout(resolve, 350));
      return fail ? json({ error: "TEMPORARY" }, 503) : json(gouji);
    }
    return json({ error: "NOT_FOUND" }, 404);
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const capture = async name => {
    if (!captureDir) return;
    await page.addStyleTag({ content: ".toast { display: none !important; }" });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(captureDir, name), fullPage: true });
  };
  const noOverflow = async label => {
    const size = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth }));
    assert.ok(size.page <= size.viewport + 1, `${label}: ${JSON.stringify(size)}`);
  };
  const game = name => page.getByRole("navigation", { name: "选择游戏" }).getByRole("button", { name: new RegExp(name) });
  const board = name => page.getByRole("group", { name: "选择榜单" }).getByRole("button", { name, exact: true });
  await page.goto(origin);
  await page.getByRole("navigation").getByRole("button", { name: /排行榜/ }).click();
  await page.getByRole("heading", { name: "综合胜率榜" }).waitFor();
  await page.locator(".ranking-entry").first().waitFor();
  assert.match(await page.locator(".ranking-list").innerText(), /超长昵称测试玩家/);
  await page.locator(".ranking-entry").first().click();
  assert.match(await page.locator(".ranking-detail").innerText(), /保皇.*够级/s);
  await noOverflow("PC all and detail");
  await capture("01-overall-pc.png");
  await game("保皇").click();
  await board("登基榜").click();
  assert.equal(await page.locator(".ranking-entry").count(), 1);
  await board("忠诚榜").click();
  assert.equal(await page.locator(".ranking-entry").count(), 1);
  await board("积分榜").click();
  await page.locator(".ranking-entry").first().click();
  assert.match(await page.locator(".ranking-detail").innerText(), /皇帝身份.*侍卫身份/s);
  await capture("02-baohuang-pc.png");
  await game("够级").click();
  await board("积分榜").click();
  assert.deepEqual(await page.locator(".ranking-entry .global-rank").allTextContents().then(values => values.slice(0, 3)), ["1", "1", "1"]);
  await page.locator(".ranking-entry").first().click();
  assert.match(await page.locator(".ranking-detail").innerText(), /参与组数/);
  await capture("03-gouji-pc.png");
  await board("最佳团队胜率榜").click();
  assert.equal(await page.locator(".ranking-entry").count(), 2);
  await page.locator(".ranking-entry").first().click();
  await capture("04-team-pc.png");
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(`team and detail ${width}`);
    await game("综合总榜").click();
    await page.locator(".ranking-entry").first().click();
    await noOverflow(`overall and long name ${width}`);
    await game("保皇").click();
    await board("积分榜").click();
    await noOverflow(`Bao and large points ${width}`);
    if (width === 390) await capture("08-baohuang-mobile.png");
    await game("够级").click();
    await board("积分榜").click();
    await noOverflow(`Gouji and large points ${width}`);
    if (width === 390) {
      await capture("05-gouji-mobile.png");
      await game("综合总榜").click();
      await page.locator(".ranking-entry").first().click();
      await capture("06-overall-mobile.png");
      await game("够级").click();
      await board("最佳团队胜率榜").click();
      await capture("07-team-mobile.png");
    }
    await board("最佳团队胜率榜").click();
  }
  // Reload the page to exercise both loading and API failure without producing partial combined ranks.
  delayed = true;
  await page.reload();
  await page.getByRole("navigation").getByRole("button", { name: /排行榜/ }).click();
  await page.getByRole("status").getByText(/正在读取够级历史/).waitFor();
  await page.locator(".ranking-entry").first().waitFor();
  fail = true;
  await page.reload();
  await page.getByRole("navigation").getByRole("button", { name: /排行榜/ }).click();
  await page.getByText(/够级历史读取失败/).waitFor();
  assert.equal(await page.locator(".ranking-entry").count(), 0);
  fail = false;
  await page.getByRole("button", { name: "重新读取" }).click();
  await page.locator(".ranking-entry").first().waitFor();
  db.rounds = []; gouji.groups = []; gouji.rounds = []; db.revision++; gouji.revision++;
  await page.reload();
  await page.getByRole("navigation").getByRole("button", { name: /排行榜/ }).click();
  await page.getByText("暂无战绩").waitFor();
  await noOverflow("empty standings");
  assert.deepEqual(errors, []);
  console.log("PASS: multi-game boards, player/team details, loading/error/retry, 320/390/768/1440 widths and no overflow.");
} finally {
  if (browser) await browser.close();
  await vite.close();
}
