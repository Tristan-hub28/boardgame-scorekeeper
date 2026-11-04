// Isolated Guandan UI smoke test. All API requests are intercepted in memory.
import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { emptyDatabase } from "../src/domain/store.ts";
import { DEFAULT_RULES, replay } from "../src/games/guandan/core.ts";

const origin = "http://127.0.0.1:5183";
const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-guandan-${process.pid}`,
  server: { host: "127.0.0.1", port: 5183, strictPort: true } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.stack || error.message));
  const db = emptyDatabase(), ids = Array.from({ length: 4 }, () => randomUUID());
  const players = ids.map((id, i) => ({ id, name: `测试玩家${i + 1}`, active: true, createdAt: new Date().toISOString() }));
  let room;
  const guandan = { revision: 0, players, rooms: [] };
  const update = () => { guandan.revision = db.revision;
    if (room) room.result = replay(room.lineup, room.initialLevels, room.entries, room.rules, room.finishedManually); };
  await context.route(`${origin}/api/**`, route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/session") return json({ authenticated: true, csrfToken: "test-csrf", expiresAt: "2035-01-01T00:00:00.000Z" });
    if (path === "/api/data") return json(db);
    if (path === "/api/guandan/data") return json(guandan);
    if (path === "/api/gouji/data") return json({ revision: db.revision, players, rooms: [], groups: [], rounds: [], schemes: [] });
    if (path === "/api/command" && request.method() === "POST") {
      const command = request.postDataJSON();
      assert.equal(command.expectedRevision, db.revision);
      let id = randomUUID();
      if (command.action === "guandan.room.create") {
        room = { id, name: command.payload.name, status: "active", createdAt: new Date().toISOString(),
          lineup: command.payload.lineup, initialLevels: command.payload.initialLevels,
          rules: command.payload.rules, ruleVersions: [command.payload.rules], entries: [], finishedManually: false };
        guandan.rooms.push(room);
      } else if (command.action === "guandan.hand.save") {
        room.entries.push({ id, kind: "hand", input: command.payload.input, rules: structuredClone(room.rules) });
      } else return json({ error: "UNEXPECTED_COMMAND" }, 400);
      db.revision++; update();
      return json({ revision: db.revision, entityId: id });
    }
    return json({ error: "NOT_FOUND" }, 404);
  });
  await page.goto(origin);
  try { await page.getByRole("heading", { name: "房间", exact: true }).waitFor({ timeout: 5000 }); }
  catch (cause) { console.error("Page errors:", errors, "Body:", await page.locator("body").innerText()); throw cause; }
  await page.locator(".catalog-game-card").filter({ hasText: "掼蛋" }).click();
  await page.getByRole("heading", { name: "掼蛋", exact: true }).waitFor();
  await page.getByRole("button", { name: "＋ 创建房间" }).click();
  const create = page.getByRole("dialog", { name: "创建掼蛋房间" });
  await create.getByLabel("房间名称").fill("掼蛋浏览器测试");
  for (let i = 0; i < 4; i++) await create.getByLabel(`${i < 2 ? "甲队" : "乙队"} ${i % 2 + 1} 号`).selectOption(ids[i]);
  await create.getByText("高级设置（默认收起）").click();
  await create.getByRole("button", { name: "配置规则" }).click();
  const rules = page.getByRole("dialog", { name: "新房间规则" });
  await rules.getByLabel("规则预设").selectOption("custom");
  await rules.getByText("等级与升级设置").click();
  await rules.getByLabel("搭档第2名升几级").fill("4");
  await rules.getByRole("button", { name: "保存规则" }).click();
  await create.getByRole("button", { name: "创建房间" }).click();
  await page.getByRole("heading", { name: "掼蛋浏览器测试" }).waitFor();
  await page.getByRole("button", { name: "＋ 记录一副牌" }).click();
  const dialog = page.getByRole("dialog", { name: "记录一副牌" });
  for (const name of players.map(p => p.name)) await dialog.locator(".guandan-player-buttons button").filter({ hasText: name }).click();
  await dialog.getByRole("button", { name: "核对结果" }).click();
  assert.match(await dialog.innerText(), /甲队头游.*升4级/s);
  await dialog.getByRole("button", { name: "确认保存" }).click();
  await page.getByText("甲队 2 → 6").waitFor();
  assert.equal(room.result.levels[0], 4);
  await page.getByRole("button", { name: "本场排行榜" }).click();
  const matchRanking = page.getByRole("dialog", { name: "本场排行榜" });
  assert.match(await matchRanking.innerText(), /测试玩家1/);
  assert.match(await matchRanking.innerText(), /累计升级 4 级/);
  await mkdir("test-results/guandan", { recursive: true });
  if (await page.getByRole("button", { name: "关闭提示" }).count()) await page.getByRole("button", { name: "关闭提示" }).click();
  for (const width of [320,390,768,1440]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: ranking overflow`);
    await page.screenshot({ path: `test-results/guandan/match-ranking-${width}.png`, fullPage: false });
  }
  await matchRanking.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("navigation").getByRole("button", { name: /排行榜/ }).click();
  await page.getByRole("button", { name: /掼蛋.*个人胜率与队伍比赛/ }).click();
  await page.getByRole("heading", { name: "胜率榜" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: mobile Guandan entry, room creation, custom rules, four-place preview, saved upgrade, and rankings tab.");
} finally { await browser?.close(); await vite.close(); }
