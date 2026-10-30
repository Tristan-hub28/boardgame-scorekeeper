// Isolated responsive audit. API reads are fulfilled in memory; no cloud service is contacted.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { importFixture } from "../tests/import-fixture.ts";
import { defaultScheme } from "../src/games/gouji/core/rules.ts";
import { DEFAULT_RULES, replay } from "../src/games/guandan/core.ts";

const origin = "http://127.0.0.1:5197";
const output = "test-results/layout-audit";
const widths = [320, 375, 390, 430, 768, 1024, 1440, 1920];
const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-layout-${process.pid}`,
  server: { host: "127.0.0.1", port: 5197, strictPort: true } });
let browser;
try {
  await mkdir(output, { recursive: true });
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  await context.addCookies([{ name: "scorekeeper_session", value: "layout-test", url: origin }]);
  const page = await context.newPage();
  const errors = [], reports = [];
  page.on("pageerror", error => { errors.push(error.message); console.error("Page error:", error.message); });
  const db = importFixture().data;
  const guandanIds = Array.from({ length: 4 }, () => randomUUID());
  const guandanPlayers = guandanIds.map((id, i) => ({ id, name: `掼蛋玩家${i + 1}`, active: true, createdAt: new Date().toISOString() }));
  const guandanRules = structuredClone(DEFAULT_RULES);
  const guandanRoom = { id: randomUUID(), name: "掼蛋布局检查房间", status: "active", createdAt: new Date().toISOString(),
    lineup: guandanIds, initialLevels: [0, 0], rules: guandanRules, ruleVersions: [guandanRules], entries: [],
    finishedManually: false, result: replay(guandanIds, [0, 0], [], guandanRules, false) };
  const goujiPlayers = Array.from({ length: 6 }, (_, i) => ({ id: randomUUID(), name: `够级玩家${i + 1}`,
    active: true, createdAt: new Date().toISOString() }));
  const goujiScheme = defaultScheme(randomUUID(), new Date().toISOString());
  const goujiLineup = goujiPlayers.map((player, i) => ({ playerId: player.id, federation: i < 3 ? "a" : "b" }));
  const goujiRoom = { id: randomUUID(), name: "够级布局检查房间", status: "active", createdAt: new Date().toISOString(),
    scheme: goujiScheme, regularCount: 5, lineups: [{ version: 1, groupNumber: 1,
      changedAt: new Date().toISOString(), participants: goujiLineup }] };
  const gouji = { revision: 0, players: goujiPlayers, schemes: [goujiScheme], rooms: [goujiRoom], groups: [], rounds: [] };
  await context.route(`${origin}/api/**`, route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (request.method() !== "GET") return json({ error: "READ_ONLY_LAYOUT_AUDIT" }, 405);
    if (path === "/api/auth/session") return json({ authenticated: true, csrfToken: "layout-csrf", expiresAt: "2035-01-01T00:00:00.000Z" });
    if (path === "/api/data") return json(db);
    if (path === "/api/gouji/data") return json(gouji);
    if (path === "/api/guandan/data") return json({ revision: 0, players: guandanPlayers, rooms: [guandanRoom] });
    if (path === "/api/doudizhu/data") return json({ revision: 0, players: db.players, rooms: [] });
    return json({ error: "NOT_FOUND" }, 404);
  });
  await page.goto(origin);
  await page.getByRole("heading", { name: "房间", exact: true }).waitFor();
  if (await page.locator(".toast button").count()) await page.locator(".toast button").click();
  const check = async (width, name, screenshot = false) => {
    const result = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const candidates = [...document.querySelectorAll("main, main *, [role=dialog], [role=dialog] *")]
        .filter(el => el instanceof HTMLElement && el.getClientRects().length &&
          !el.closest(".catalog-game-strip, .table-scroll"))
        .map(el => ({ tag: el.tagName, className: String(el.className).slice(0, 70), text: (el.textContent || "").trim().slice(0, 28),
          left: Math.round(el.getBoundingClientRect().left), right: Math.round(el.getBoundingClientRect().right) }))
        .filter(item => item.left < -2 || item.right > innerWidth + 2).slice(0, 8);
      const rect = dialog?.getBoundingClientRect();
      return { scrollWidth: document.documentElement.scrollWidth, viewport: innerWidth, candidates,
        bodyOverflow: getComputedStyle(document.body).overflow,
        modal: dialog && { top: Math.round(rect.top), bottom: Math.round(rect.bottom), height: Math.round(rect.height),
          clientHeight: dialog.clientHeight, scrollHeight: dialog.scrollHeight } };
    });
    reports.push({ width, name, ...result });
    if (screenshot) await page.screenshot({ path: `${output}/${name}-${width}.png`, fullPage: false });
  };
  const checkModalScroll = async () => {
    const dialog = page.getByRole("dialog").last();
    await dialog.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const lastButton = dialog.locator("button").last();
    const button = await lastButton.boundingBox(), modal = await dialog.boundingBox();
    assert.ok(button && modal && button.y >= modal.y - 1 && button.y + button.height <= modal.y + modal.height + 1,
      "last modal action must be reachable by scrolling");
  };
  const catalog = () => page.getByRole("navigation").getByRole("button", { name: /房间/ }).click();
  const openGame = name => page.locator(".catalog-game-card").filter({ hasText: name }).click();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    await catalog();
    await check(width, "catalog", true);
    await openGame("斗地主");
    await check(width, "doudizhu-home", true);
    await catalog();
    await openGame("保皇");
    await check(width, "baohuang-home", true);
    await page.getByRole("button", { name: "＋ 创建新房间" }).click();
    await check(width, "baohuang-create", true);
    await checkModalScroll();
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await page.locator(".room-card").first().click();
    await check(width, "baohuang-room", true);
    await page.getByRole("button", { name: "房间设置" }).click();
    await check(width, "baohuang-settings", true);
    await checkModalScroll();
    await page.getByRole("dialog", { name: "房间设置" }).getByRole("button", { name: "关闭" }).click();
    await catalog();
    await openGame("够级");
    await check(width, "gouji-home", true);
    await page.getByRole("button", { name: "＋ 创建新房间" }).click();
    await check(width, "gouji-create", true);
    await checkModalScroll();
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await page.locator(".room-card").first().click();
    await check(width, "gouji-room", true);
    await page.getByText("调整房间设置").click();
    await check(width, "gouji-room-settings", true);
    await catalog();
    await openGame("掼蛋");
    await page.locator(".room-card").first().waitFor();
    await check(width, "guandan-home", true);
    await page.getByRole("button", { name: "＋ 创建房间" }).click();
    await check(width, "guandan-create", true);
    await checkModalScroll();
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await page.locator(".room-card").first().click();
    await check(width, "guandan-room", true);
    await page.getByRole("button", { name: "＋ 记录一副牌" }).click();
    await check(width, "guandan-hand", true);
    await checkModalScroll();
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await page.getByRole("button", { name: /规则/ }).first().click();
    await check(width, "guandan-rules", true);
    await checkModalScroll();
    await page.getByRole("dialog").last().getByRole("button", { name: "关闭" }).click();
    await page.getByRole("navigation").getByRole("button", { name: /排行榜/ }).click();
    await page.locator(".ranking-entry").first().waitFor();
    await check(width, "rankings", true);
    await page.getByRole("navigation").getByRole("button", { name: /玩家库/ }).click();
    await check(width, "players", true);
    await page.getByRole("navigation").getByRole("button", { name: /历史战绩/ }).click();
    await check(width, "history", true);
    await page.getByRole("navigation").getByRole("button", { name: /设置/ }).click();
    await check(width, "settings", true);
  }
  await writeFile(`${output}/report.json`, JSON.stringify({ errors, reports }, null, 2));
  const failures = reports.filter(item => item.scrollWidth > item.viewport + 1 || item.candidates.length ||
    (item.modal && item.bodyOverflow !== "hidden") ||
    (item.modal && (item.modal.top < -1 || item.modal.bottom > 845)));
  console.log(JSON.stringify({ checked: reports.length, failures, errors }, null, 2));
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
} finally { await browser?.close(); await vite.close(); }
