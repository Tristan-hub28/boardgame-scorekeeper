// Local browser check. API is mocked; no cloud or production data is used.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { emptyDatabase } from "../src/domain/store.ts";
import { addFrame, createMatch } from "../src/games/eightball/core.ts";

const origin = "http://127.0.0.1:5209";
const site = await createServer({ configFile: false, server: { host: "127.0.0.1", port: 5209, strictPort: true } });
let browser;
try {
  await site.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  await context.addCookies([{ name: "scorekeeper_session", value: "local-test", url: origin }]);
  const ids = Array.from({ length: 4 }, () => randomUUID());
  const db = emptyDatabase();
  db.players = ids.map((id, index) => ({ id, name: `黑八玩家${index + 1}`, active: true, createdAt: new Date().toISOString() }));
  const singles = addFrame(createMatch([[ids[0]], [ids[1]]], 1, "singles"), { winner: 0 });
  const doubles = addFrame(createMatch([[ids[0], ids[2]], [ids[1], ids[3]]], 1, "doubles"), { winner: 1 });
  const saved = { sessions: [{ id: randomUUID(), name: "黑八测试对局", createdAt: new Date().toISOString(),
    endedAt: new Date().toISOString(), matches: [singles, doubles] }] };
  await context.addInitScript(value => localStorage.setItem("tongzhuo.eightball.v1", JSON.stringify(value)), saved);
  await context.route(`${origin}/api/**`, route => {
    const path = new URL(route.request().url()).pathname;
    const body = path === "/api/auth/session" ? { authenticated: true, csrfToken: "test", expiresAt: "2035-01-01T00:00:00.000Z" }
      : path === "/api/data" ? db : { revision: 0, players: db.players, rooms: [], groups: [], rounds: [], schemes: [] };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator("#catalog-title-billiards").click();
  await page.locator(".catalog-game-card").filter({ hasText: "中式黑八" }).click();
  await page.getByRole("button", { name: "对局", exact: true }).last().click();
  await page.getByRole("button", { name: "本场排行榜" }).click();
  await page.getByText("黑八测试对局 · 本场排行榜").waitFor();
  assert.equal(await page.locator(".match-rank-card").count(), 2);
  await page.getByRole("button", { name: "双打个人" }).click();
  assert.equal(await page.locator(".match-rank-card").count(), 4);
  await page.getByRole("button", { name: "双打组合" }).click();
  assert.equal(await page.locator(".match-rank-card").count(), 2);
  assert.match(await page.locator(".match-leaderboard").innerText(), /积分/);
  await mkdir("test-results/eightball", { recursive: true });
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: overflow`);
    await page.screenshot({ path: `test-results/eightball/match-ranking-${width}.png`, fullPage: false });
  }
  console.log("PASS: eightball session ranking separates singles, doubles and pairs at four widths.");
} finally { await browser?.close(); await site.close(); }
