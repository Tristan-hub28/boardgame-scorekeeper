// Isolated UI checks. All API traffic is fulfilled in memory; no production service is contacted.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { emptyDatabase } from "../src/domain/store.ts";
import { defaultScheme } from "../src/games/gouji/core/rules.ts";

const origin = "http://127.0.0.1:5177";
const vite = await createServer({
  configFile: false,
  cacheDir: `test-results/vite-catalog-${process.pid}`,
  server: { host: "127.0.0.1", port: 5177, strictPort: true },
});
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({
    executablePath: process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: true,
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN", hasTouch: true });
  await context.addCookies([{ name: "scorekeeper_session", value: "catalog-test", url: origin }]);
  const page = await context.newPage();
  const errors = [];
  const writes = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.route(`${origin}/api/**`, route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (request.method() !== "GET") {
      writes.push(path);
      return json({ error: "READ_ONLY_TEST" }, 405);
    }
    if (path === "/api/auth/session") return json({ authenticated: true, csrfToken: "catalog-csrf", expiresAt: "2035-01-01T00:00:00.000Z" });
    if (path === "/api/data") return json(emptyDatabase());
    if (path === "/api/doudizhu/data") return json({ revision: 0, players: [], rooms: [] });
    if (path === "/api/gouji/data") return json({ revision: 0, players: [], rooms: [], groups: [], rounds: [],
      schemes: [defaultScheme("00000000-0000-4000-8000-000000000150", "2026-10-25T00:00:00.000Z")] });
    return json({ error: "NOT_FOUND" }, 404);
  });
  await mkdir("test-results", { recursive: true });
  await page.goto(origin);
  await page.getByRole("heading", { name: "房间", exact: true }).waitFor();
  const toggle = id => page.locator(`#catalog-title-${id}`);
  const card = label => page.locator(".catalog-game-card").filter({ hasText: label });
  const isExpanded = async id => (await toggle(id).getAttribute("aria-expanded")) === "true";
  assert.equal(await page.getByRole("navigation").getByRole("button", { name: /房间/ }).count(), 1);
  assert.deepEqual(await page.locator(".catalog-category-title strong").allTextContents(), ["纸牌", "麻将", "台球", "桌游"]);
  assert.deepEqual(await Promise.all(["cards", "mahjong", "billiards", "board"].map(isExpanded)), [true, false, false, false]);
  assert.equal(await card("保皇").isVisible(), true);
  assert.equal(await card("够级").isVisible(), true);
  assert.equal(await card("斗地主").isVisible(), true);
  assert.equal(await page.locator(".catalog-preview").count(), 3);
  await page.screenshot({ path: "test-results/catalog-desktop.png", fullPage: true });

  await toggle("mahjong").click();
  assert.equal(await isExpanded("mahjong"), true);
  assert.equal(await isExpanded("cards"), true, "categories open independently");
  await toggle("cards").click();
  assert.equal(await isExpanded("cards"), false);
  assert.equal(await page.locator("#catalog-games-cards").isVisible(), false);
  assert.match(await page.locator(".catalog-category").first().innerText(), /保皇.*够级.*斗地主/s);
  await toggle("cards").click();
  await card("够级").click();
  await page.getByRole("heading", { name: "够级", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "＋ 创建新房间" }).count(), 1);
  await page.getByRole("button", { name: /返回游戏分类/ }).click();
  assert.equal(await isExpanded("mahjong"), true, "expanded state survives navigation");
  assert.equal(await isExpanded("cards"), true);
  await toggle("billiards").click();
  await card("中式黑八").click();
  await page.getByRole("heading", { name: "创建对局", exact: true }).waitFor();
  await page.screenshot({ path: "test-results/catalog-eightball.png", fullPage: true });
  await page.getByRole("button", { name: /返回台球玩法/ }).click();
  await card("保皇").click();
  await page.getByRole("heading", { name: "保皇", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "＋ 创建新房间" }).count(), 1);
  await page.screenshot({ path: "test-results/catalog-baohuang.png", fullPage: true });
  await page.getByRole("button", { name: /返回游戏分类/ }).click();
  await card("斗地主").click();
  await page.getByRole("heading", { name: "斗地主", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "＋ 创建房间" }).count(), 1);
  await page.getByRole("button", { name: /返回游戏分类/ }).click();
  assert.equal(await isExpanded("billiards"), true);
  for (const [category, label] of [
    ["mahjong", "地方麻将"],
    ["billiards", "台球追分"], ["billiards", "斯诺克"], ["board", "更多桌游"],
  ]) {
    if (!await isExpanded(category)) await toggle(category).click();
    await card(label).click();
    await page.getByRole("heading", { name: label, exact: true }).waitFor();
    assert.match(await page.locator("main").innerText(), /尚未开放/);
    assert.equal(await page.getByRole("button", { name: /创建新房间|记录新一局/ }).count(), 0);
    await page.getByRole("button", { name: /返回游戏分类/ }).click();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await toggle("mahjong").click();
  await toggle("billiards").click();
  await toggle("board").click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile page must not overflow horizontally");
  const navTops = await page.getByRole("navigation").getByRole("button").evaluateAll(
    buttons => buttons.map(button => button.getBoundingClientRect().top),
  );
  assert.equal(new Set(navTops).size, 1, "all five mobile navigation entries stay in one row");
  const strip = page.locator("#catalog-games-cards");
  const measure = await strip.evaluate(el => ({ width: el.clientWidth, content: el.scrollWidth, touch: getComputedStyle(el).touchAction }));
  assert.ok(measure.content > measure.width, "game cards need a horizontal scroll area on mobile");
  assert.match(measure.touch, /pan-y/, "vertical touch scrolling must remain allowed");
  await strip.evaluate(el => el.scrollLeft = el.scrollWidth);
  assert.ok(await strip.evaluate(el => el.scrollLeft) > 0, "game cards scroll horizontally");
  await strip.evaluate(el => el.scrollLeft = 0);
  const boundsForWheel = await strip.boundingBox();
  await page.mouse.move(boundsForWheel.x + boundsForWheel.width / 2, boundsForWheel.y + boundsForWheel.height / 2);
  await page.mouse.wheel(140, 0);
  assert.ok(await strip.evaluate(el => el.scrollLeft) > 0, "mouse or trackpad scrolls game cards horizontally");
  await strip.evaluate(el => el.scrollLeft = 0);
  const bounds = await strip.boundingBox();
  const touchY = Math.round(bounds.y + bounds.height / 2);
  const client = await context.newCDPSession(page);
  const touch = (type, x) => client.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ x, y: touchY }],
  });
  const startX = Math.round(bounds.x + bounds.width - 26);
  await touch("touchStart", startX);
  for (let step = 1; step <= 8; step++)
    await touch("touchMove", startX - step * 27);
  await touch("touchEnd", 0);
  assert.ok(await strip.evaluate(el => el.scrollLeft) > 0, "touch swipe scrolls game cards horizontally");
  await strip.evaluate(el => el.scrollLeft = 0);
  await page.screenshot({ path: "test-results/catalog-mobile.png", fullPage: true });
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y: touchY }] });
  for (let step = 1; step <= 8; step++)
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: startX, y: touchY - step * 20 }] });
  await touch("touchEnd", 0);
  assert.ok(await page.evaluate(() => window.scrollY) > 0, "vertical touch swipe still scrolls the category page");
  assert.deepEqual(writes, [], "catalog and previews never send a write request");
  assert.deepEqual(errors, []);
  console.log("PASS: four categories, independent toggles, preserved state, Bao entry, read-only previews, mobile horizontal/vertical scrolling, no API writes.");
} finally {
  if (browser) await browser.close();
  await vite.close();
}
