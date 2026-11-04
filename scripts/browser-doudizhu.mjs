// Full Dou Dizhu UI smoke test with in-memory API responses only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { emptyDatabase } from "../src/domain/store.ts";
import { DEFAULT_FACTORS, replay } from "../src/games/doudizhu/core.ts";

const origin = "http://127.0.0.1:5198";
const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-doudizhu-${process.pid}`,
  server: { host: "127.0.0.1", port: 5198, strictPort: true } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  await context.addCookies([{ name: "scorekeeper_session", value: "doudizhu-test", url: origin }]);
  const page = await context.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const db = emptyDatabase(), ids = Array.from({ length: 4 }, () => randomUUID());
  const players = ids.map((id, i) => ({ id, name: `斗地主玩家${i + 1}`, active: true, createdAt: new Date().toISOString() }));
  db.players = players;
  const data = { revision: 0, players, rooms: [] };
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await context.route(`${origin}/api/**`, route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === "/api/auth/session") return json(route, { authenticated: true, csrfToken: "test-csrf", expiresAt: "2035-01-01T00:00:00.000Z" });
    if (path === "/api/data") return json(route, db);
    if (path === "/api/doudizhu/data") return json(route, data);
    if (path === "/api/gouji/data") return json(route, { revision: db.revision, players, rooms: [], groups: [], rounds: [], schemes: [] });
    if (path === "/api/guandan/data") return json(route, { revision: db.revision, players, rooms: [] });
    if (path === "/api/command" && request.method() === "POST") {
      const command = request.postDataJSON();
      assert.equal(command.expectedRevision, db.revision);
      const p = command.payload;
      let entityId = randomUUID();
      const room = data.rooms.find(item => item.id === p.roomId);
      if (command.action === "doudizhu.room.create") {
        data.rooms.push({ id: entityId, name: p.name, status: "active", createdAt: new Date().toISOString(),
          players: p.players, memberships: [{ version: 1, players: p.players, at: new Date().toISOString() }],
          rules: { ...p.rules, version: 1 }, ruleVersions: [{ ...p.rules, version: 1 }], entries: [], result: replay([]) });
      } else if (command.action === "doudizhu.room.rules") {
        room.rules = { ...p.rules, version: room.rules.version + 1 }; room.ruleVersions.push(room.rules); entityId = room.id;
      } else if (command.action === "doudizhu.room.players") {
        room.players = p.players; room.memberships.push({ version: room.memberships.length + 1, players: p.players, at: new Date().toISOString() }); entityId = room.id;
      } else if (command.action === "doudizhu.round.save") {
        if (p.roundId) {
          const entry = room.entries.find(item => item.id === p.roundId);
          entry.input = p.input; entry.reason = p.reason; entityId = p.roundId;
        } else room.entries.push({ id: entityId, input: p.input, rules: structuredClone(room.rules), createdAt: new Date().toISOString() });
        room.result = replay(room.entries);
      } else if (command.action === "doudizhu.round.revoke") {
        const entry = room.entries.find(item => item.id === p.roundId);
        entry.revoked = true; entry.reason = p.reason; room.result = replay(room.entries); entityId = p.roundId;
      } else return json(route, { error: "UNEXPECTED_COMMAND" }, 400);
      db.revision++; data.revision = db.revision;
      return json(route, { revision: db.revision, entityId });
    }
    return json(route, { error: "NOT_FOUND" }, 404);
  });
  await mkdir("test-results/doudizhu", { recursive: true });
  await page.goto(origin);
  await page.getByRole("heading", { name: "房间", exact: true }).waitFor();
  await page.locator(".catalog-game-card").filter({ hasText: "斗地主" }).click();
  await page.getByRole("heading", { name: "斗地主", exact: true }).waitFor();
  await page.getByRole("button", { name: "＋ 创建房间" }).click();
  const create = page.getByRole("dialog", { name: "创建斗地主房间" });
  await create.getByLabel("房间名称").fill("斗地主浏览器测试");
  for (let i=0;i<3;i++) await create.getByLabel(`上场玩家 ${i+1}`).selectOption(ids[i]);
  await create.getByRole("button", { name: "创建房间" }).click();
  await page.getByRole("heading", { name: "斗地主浏览器测试" }).waitFor();
  await page.getByRole("button", { name: "＋ 记录新一局" }).click();
  let round = page.getByRole("dialog", { name: "记录新一局" });
  await round.locator("select").first().selectOption(ids[0]);
  await round.getByLabel("地主胜").check();
  assert.match(await round.innerText(), /总倍数 ×1/);
  await round.getByRole("button", { name: "预览结算" }).click();
  await round.getByRole("button", { name: "确认保存" }).click();
  await page.getByText("斗地主玩家1 +2").waitFor();
  assert.deepEqual(data.rooms[0].result.totals, { [ids[0]]: 2, [ids[1]]: -1, [ids[2]]: -1 });
  await page.getByRole("button", { name: "修改规则" }).click();
  const rules = page.getByRole("dialog", { name: "修改后续规则" });
  await rules.getByLabel("基础分").fill("2");
  await rules.getByText("高级自定义计分（默认收起）").click();
  await rules.getByLabel("启用高级计分").check();
  await rules.getByRole("button", { name: "保存规则" }).click();
  await page.getByRole("button", { name: "＋ 记录新一局" }).click();
  round = page.getByRole("dialog", { name: "记录新一局" });
  await round.locator("select").first().selectOption(ids[1]);
  await round.getByLabel("农民胜").check();
  await round.getByText("本局高级因素（无特殊情况可不填）").click();
  await round.getByLabel("叫分").selectOption("3");
  await round.getByLabel("普通炸弹数量").fill("1");
  assert.match(await round.innerText(), /总倍数 ×6/);
  await round.getByRole("button", { name: "预览结算" }).click();
  await round.getByRole("button", { name: "确认保存" }).click();
  assert.equal(data.rooms[0].result.totals[ids[1]], -25);
  const history = page.locator(".doudizhu-history").first();
  await history.getByText(/规则 v2/).waitFor();
  await history.getByRole("button", { name: "查看详情" }).click();
  assert.match(await page.getByRole("dialog", { name: "对局详情" }).innerText(), /总倍数 ×6/);
  await page.getByRole("dialog", { name: "对局详情" }).getByRole("button", { name: "关闭" }).first().click();
  await history.getByRole("button", { name: "撤销" }).click();
  const revoke = page.getByRole("dialog", { name: "撤销错误对局" });
  await revoke.getByLabel("撤销原因").fill("测试撤销");
  await revoke.getByRole("button", { name: "确认撤销" }).click();
  assert.deepEqual(data.rooms[0].result.totals, { [ids[0]]: 2, [ids[1]]: -1, [ids[2]]: -1 });
  await page.locator(".doudizhu-history").last().getByRole("button", { name: "更正" }).click();
  const edit = page.getByRole("dialog", { name: "更正历史对局" });
  await edit.getByLabel("农民胜").check();
  await edit.getByLabel("历史修改原因").fill("胜负录错");
  await edit.getByRole("button", { name: "预览结算" }).click();
  await edit.getByRole("button", { name: "确认保存" }).click();
  assert.deepEqual(data.rooms[0].result.totals, { [ids[0]]: -2, [ids[1]]: 1, [ids[2]]: 1 });
  await page.getByRole("button", { name: "本场排行榜" }).click();
  const matchRanking = page.getByRole("dialog", { name: "本场排行榜" });
  assert.match(await matchRanking.innerText(), /斗地主玩家1/);
  assert.match(await matchRanking.innerText(), /-2/);
  await matchRanking.getByRole("button", { name: "按胜率" }).click();
  assert.match(await matchRanking.innerText(), /100.0%/);
  if (await page.getByRole("button", { name: "关闭提示" }).count()) await page.getByRole("button", { name: "关闭提示" }).click();
  for (const width of [320,390,768,1440]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: ranking overflow`);
    await page.screenshot({ path: `test-results/doudizhu/match-ranking-${width}.png`, fullPage: false });
  }
  await matchRanking.getByRole("button", { name: "关闭" }).click();
  for (const width of [320,375,390,430,768,1024,1440]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: horizontal overflow`);
    await page.screenshot({ path: `test-results/doudizhu/room-${width}.png`, fullPage: false });
    await page.getByRole("button", { name: "＋ 记录新一局" }).click();
    const dialog = page.getByRole("dialog", { name: "记录新一局" });
    const bounds = await dialog.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y >= 0 && bounds.y + bounds.height <= 845);
    await dialog.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const action = await dialog.getByRole("button", { name: "预览结算" }).boundingBox();
    assert.ok(action && action.y >= bounds.y && action.y + action.height <= bounds.y + bounds.height + 1);
    await page.screenshot({ path: `test-results/doudizhu/round-${width}.png`, fullPage: false });
    await dialog.getByRole("button", { name: "关闭" }).click();
  }
  await page.getByRole("navigation").getByRole("button", { name: /排行榜/ }).click();
  await page.getByRole("button", { name: /斗地主.*个人积分与胜率/ }).click();
  await page.getByRole("heading", { name: "积分榜" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: Dou Dizhu create, base/advanced preview, save, details, revoke, ranking and 7 responsive widths.");
} finally { await browser?.close(); await vite.close(); }
