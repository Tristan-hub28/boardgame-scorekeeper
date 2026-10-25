// Browser QA against an in-memory API that follows the server command contract.
// It never connects to, writes to, or clears the Supabase project.
import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { emptyDatabase } from "../src/domain/store.ts";
import { applyCommand } from "../server/commands.ts";
import { calculate } from "../src/domain/rules.ts";

const origin = "http://127.0.0.1:5174";
const vite = await createServer({
  configFile: false,
  cacheDir: `test-results/vite-browser-${process.pid}`,
  server: { host: "127.0.0.1", port: 5174, strictPort: true },
});
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const db = emptyDatabase();
  const requests = new Map();
  const commands = [];
  const attempts = [];
  const csrfToken = "browser-smoke-csrf";
  const cookieName = "scorekeeper_session";
  let failAfterCommit = false;
  const json = (route, body, status = 200, headers = {}) => route.fulfill({
    status, contentType: "application/json", body: JSON.stringify(body), headers,
  });
  await context.route(`${origin}/api/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const authorized = request.headers().cookie?.includes(`${cookieName}=browser-smoke-token`);
    if (path === "/api/auth/login" && request.method() === "POST") {
      const password = request.postDataJSON().password;
      if (password !== "browser-smoke-password") return json(route, { error: "WRONG_PASSWORD", message: "访问密码错误" }, 401);
      return json(route, { authenticated: true, csrfToken, expiresAt: new Date(Date.now() + 3600000).toISOString() }, 200,
        { "Set-Cookie": `${cookieName}=browser-smoke-token; Path=/; HttpOnly; Secure; SameSite=Strict` });
    }
    if (!authorized) return json(route, { error: "UNAUTHORIZED", message: "登录已过期" }, 401);
    if (path === "/api/auth/session") return json(route, { authenticated: true, csrfToken, expiresAt: new Date(Date.now() + 3600000).toISOString() });
    if (path === "/api/auth/logout") {
      if (request.headers()["x-csrf-token"] !== csrfToken) return json(route, { error: "CSRF", message: "无效的请求" }, 403);
      return json(route, { authenticated: false }, 200, { "Set-Cookie": `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
    }
    if (path === "/api/data" || path === "/api/export") return json(route, db);
    if (path !== "/api/command" || request.method() !== "POST") return json(route, { error: "NOT_FOUND" }, 404);
    if (request.headers()["x-csrf-token"] !== csrfToken) return json(route, { error: "CSRF", message: "无效的请求" }, 403);
    const input = request.postDataJSON();
    attempts.push(input);
    const previous = requests.get(input.requestId);
    if (previous) return json(route, { ...previous, replayed: true });
    if (input.expectedRevision !== db.revision) return json(route,
      { error: "STALE_VERSION", message: "数据已在其他设备更新，请刷新最新数据后重试" }, 409);
    try {
      const draft = structuredClone(db);
      const result = applyCommand(draft, { action: input.action, payload: input.payload });
      Object.assign(db, draft, { revision: db.revision + 1 });
      const response = { revision: db.revision, ...result };
      requests.set(input.requestId, response);
      commands.push({ requestId: input.requestId, action: input.action });
      if (failAfterCommit) { failAfterCommit = false; return route.abort("failed"); }
      return json(route, response);
    } catch (error) { return json(route, { error: "INVALID_DATA", message: error.message }, 400); }
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const dialog = () => page.getByRole("dialog");
  const openBao = () => page.locator(".catalog-game-card").filter({ hasText: "保皇" }).click();
  await page.goto(origin);
  await page.getByLabel("内测访问密码").fill("wrong");
  await click("进入计分器");
  await page.getByText("访问密码错误").waitFor();
  await page.getByLabel("内测访问密码").fill("browser-smoke-password");
  await click("进入计分器");
  await page.getByRole("heading", { name: "房间", exact: true }).waitFor();
  await openBao();
  await page.getByRole("heading", { name: "保皇", exact: true }).waitFor();
  await page.evaluate(() => localStorage.setItem("tongzhuo.scorekeeper.v1", "{\"revision\":999}"));
  await click("＋ 创建新房间");
  for (const name of ["阿青", "小林", "小周", "小陈", "小赵"]) {
    await page.getByLabel("新玩家昵称").fill(name);
    await dialog().getByRole("button", { name: "添加", exact: true }).click();
  }
  assert.equal(db.players.length, 5);
  await click("＋ 新建方案");
  await click("填入示例");
  await click("保存积分方案");
  assert.equal(db.schemes.length, 1);
  failAfterCommit = true;
  await click("创建并进入房间");
  await page.getByText("无法确认本次保存结果", { exact: false }).waitFor();
  await click("重试同一请求");
  await page.getByRole("button", { name: "＋ 记录新一局" }).waitFor();
  assert.equal(db.rooms.length, 1);
  const roomAttempts = attempts.filter(input => input.action === "room.create");
  assert.equal(roomAttempts.length, 2);
  assert.deepEqual(roomAttempts[1], roomAttempts[0], "room retry preserves ID, revision and payload, then navigates to the created room");
  await click("＋ 记录新一局");
  const ids = db.players.map((player) => player.id);
  await page.getByLabel("选择皇帝").selectOption(ids[0]);
  await page.getByLabel("选择侍卫").selectOption(ids[1]);
  for (const name of ["阿青", "小林", "小周", "小陈", "小赵"])
    await dialog().locator(".order-players button").filter({ hasText: name }).click();
  await click("预览本局结果");
  failAfterCommit = true;
  await click("确认保存本局");
  await page.getByText("无法确认本次保存结果", { exact: false }).waitFor();
  assert.equal(db.rounds.length, 1);
  await click("重试同一请求");
  try { await dialog().waitFor({ state: "hidden", timeout: 5000 }); }
  catch (error) { console.error("Retry state:", await page.locator("body").innerText()); throw error; }
  assert.equal(db.rounds.length, 1);
  assert.match(await page.locator(".leaderboard").innerText(), /阿青/);
  const roundAttempts = attempts.filter(input => input.action === "round.save");
  assert.equal(roundAttempts.length, 2);
  assert.deepEqual(roundAttempts[1], roundAttempts[0], "round retry must send exactly the same command");
  await page.reload();
  await openBao();
  await page.locator(".room-card").first().click();
  assert.equal(db.rounds.length, 1);
  assert.match(await page.locator(".leaderboard").innerText(), /阿青/);
  await click("修改记录");
  await click("重新排序");
  for (const name of ["小周", "小陈", "小赵", "阿青", "小林"])
    await dialog().locator(".order-players button").filter({ hasText: name }).click();
  await page.getByLabel("历史修改原因").fill("纠正出牌顺序");
  await click("预览本局结果");
  await click("确认保存修改");
  await dialog().waitFor({ state: "hidden" });
  assert.equal(db.rounds[0].revisions.length, 1);
  await click("更换玩家");
  await dialog().locator(".player-option").filter({ hasText: "小赵" }).click();
  await page.getByLabel("新玩家昵称").fill("小吴");
  await dialog().getByRole("button", { name: "添加", exact: true }).click();
  await click("确认上场名单");
  await dialog().waitFor({ state: "hidden" });
  assert.equal(db.rooms[0].currentPlayerIds.includes(ids[4]), false);
  await click("房间设置");
  await page.getByLabel("计分模式").selectOption("combined");
  await click("修改分值并创建新版本");
  await page.getByLabel("头科加成").fill("5");
  await page.getByLabel("倍率", { exact: true }).fill("2");
  await click("保存为新版本");
  await click("保存房间设置");
  await dialog().waitFor({ state: "hidden" });
  assert.equal(db.rooms[0].mode, "combined");
  assert.equal(db.rooms[0].scheme.version, 2);
  assert.equal(db.rounds[0].mode, "standard");
  assert.equal(db.rounds[0].scheme.version, 1);
  await click("＋ 记录新一局");
  await page.getByLabel("选择皇帝").selectOption(ids[0]);
  await page.getByLabel("选择侍卫").selectOption(ids[1]);
  for (const name of ["阿青", "小林", "小周", "小陈", "小吴"])
    await dialog().locator(".order-players button").filter({ hasText: name }).click();
  await click("预览本局结果");
  await click("确认保存本局");
  await dialog().waitFor({ state: "hidden" });
  assert.equal(db.rounds[1].mode, "combined");
  assert.equal(db.rounds[1].scheme.version, 2);
  assert.equal(db.rounds[1].autoScores[ids[0]], 16);
  assert.ok(!db.rounds[1].playerIds.includes(ids[4]));
  await page.locator(".round-card").filter({ hasText: "第 1 局" })
    .getByRole("button", { name: "撤销对局", exact: true }).click();
  await page.getByLabel("撤销原因").fill("误记测试局");
  await click("保存");
  await dialog().waitFor({ state: "hidden" });
  assert.ok(db.rounds[0].revokedAt);
  // Simulate a write from another device while this page still has an old revision.
  applyCommand(db, { action: "player.add", payload: { name: "其他设备新增" } });
  db.revision++;
  await page.getByRole("navigation").getByRole("button", { name: /玩家库/ }).click();
  await click("＋ 添加玩家");
  await page.getByLabel("玩家昵称").fill("本机旧版本");
  await click("保存");
  await page.getByText("云端数据需要刷新", { exact: false }).waitFor();
  assert.equal(db.players.some((player) => player.name === "本机旧版本"), false);
  await click("读取最新数据");
  await page.getByText("其他设备新增").waitFor();
  await page.getByRole("navigation").getByRole("button", { name: /历史战绩/ }).click();
  assert.match(await page.locator("main").innerText(), /第 2 局/);
  await page.getByRole("navigation").getByRole("button", { name: /玩家库/ }).click();
  await page.locator(".player-card").filter({ hasText: "阿青" }).locator(".profile-link").click();
  assert.match(await page.locator("main").innerText(), /16/);
  await click("退出登录");
  await page.getByLabel("内测访问密码").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "mobile login must not overflow");
  await page.getByLabel("内测访问密码").fill("browser-smoke-password");
  await click("进入计分器");
  await page.getByRole("navigation").getByRole("button", { name: /玩家库/ }).click();
  await page.getByText("其他设备新增").waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "mobile players page must not overflow");
  assert.equal(db.players.length, 7);
  assert.equal(commands.filter((item) => item.action === "round.save").length, 3);
  // Exercise every V0.3 result through the actual editor, preview, API command and reload.
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.getByRole("navigation").getByRole("button", { name: /房间/ }).click();
  await openBao();
  await page.locator(".room-card").first().click();
  const lineup = db.rooms[0].currentPlayerIds;
  const names = lineup.map(id => db.players.find(p => p.id === id).name);
  const outcomes = { royal: "皇帝阵营胜", draw: "平局", civilian: "平民阵营胜" };
  const pairs = [[1,2,"royal"], [1,3,"royal"], [1,4,"royal"], [2,3,"royal"],
    [1,5,"draw"], [2,4,"draw"], [2,5,"civilian"], [3,4,"civilian"], [3,5,"civilian"], [4,5,"civilian"]];
  for (const [a,b,outcome] of pairs) for (const [e,g] of [[a,b],[b,a]]) {
    await click("＋ 记录新一局");
    await page.getByLabel("选择皇帝").selectOption(lineup[e-1]);
    await page.getByLabel("选择侍卫").selectOption(lineup[g-1]);
    for (const name of names) await dialog().locator(".order-players button").filter({ hasText: name }).click();
    await dialog().getByRole("heading", { name: outcomes[outcome], exact: true }).waitFor();
    await click("预览本局结果");
    await dialog().getByRole("heading", { name: outcomes[outcome], exact: true }).waitFor();
    await click("确认保存本局");
    await dialog().waitFor({ state: "hidden" });
    assert.equal(db.rounds.at(-1).outcome, outcome);
    assert.equal(db.rounds.at(-1).ruleVersion, 2);
  }
  // A legacy (1,4) draw must remain readable and editable under its original rules.
  const old = db.rounds.at(-1);
  old.emperorId = lineup[0]; old.guardId = lineup[3]; old.ruleVersion = 1;
  Object.assign(old, calculate(lineup, old.emperorId, old.guardId, lineup, old.scheme, old.mode, 1));
  old.finalScores = { ...old.autoScores };
  db.revision++;
  await page.reload();
  await openBao();
  await page.locator(".room-card").first().click();
  await page.locator(".round-card").filter({ hasText: `第 ${old.number} 局` }).getByRole("button", { name: "修改记录", exact: true }).click();
  await dialog().getByRole("heading", { name: "平局", exact: true }).waitFor();
  await page.getByLabel("历史修改原因").fill("确认旧局规则保持不变");
  await click("预览本局结果");
  await dialog().getByRole("heading", { name: "平局", exact: true }).waitFor();
  await click("确认保存修改");
  await dialog().waitFor({ state: "hidden" });
  assert.equal(db.rounds.find(r => r.id === old.id).outcome, "draw");
  assert.equal(db.rounds.find(r => r.id === old.id).ruleVersion, 1);
  await context.clearCookies();
  await page.getByRole("navigation").getByRole("button", { name: /房间/ }).click();
  await openBao();
  await page.locator(".room-card").first().click();
  await page.getByLabel("内测访问密码").waitFor();
  await page.getByText("登录已过期，请重新输入内测密码。", { exact: true }).waitFor();
  assert.equal(await page.locator(".room-card").count(), 0, "expired session hides the loaded snapshot");
  assert.deepEqual(errors, []);
  console.log("PASS: browser login, players, room, round, ranking, history edit, replacement, mode, revoke, reload, identical room/round retries, conflict, refresh, logout, session expiry, all 20 V0.3 outcomes and legacy rule edits.");
} finally {
  if (browser) await browser.close();
  await vite.close();
}
