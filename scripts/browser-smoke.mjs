// Optional browser QA. Pass the path of an installed playwright-core module in PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const modulePath = process.env.PLAYWRIGHT_MODULE;
const { chromium } = await import(
  modulePath ? pathToFileURL(modulePath).href : "playwright"
);
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
  headless: true,
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1050 },
  locale: "zh-CN",
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const byRole = (role, name) => page.getByRole(role, { name, exact: true });
const click = (name) => byRole("button", name).click();
const dialog = () => page.getByRole("dialog");
const db = () =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem("tongzhuo.scorekeeper.v1")),
  );
const dismiss = async () => {
  const close = byRole("button", "关闭提示");
  if (await close.count()) await close.click();
};
const screenshot = async (name) => {
  await dismiss();
  await page.screenshot({ path: `test-results/${name}.png`, fullPage: true });
};
try {
  await mkdir("test-results", { recursive: true });
  await page.goto("http://localhost:5173");
  await click("＋ 创建新房间");
  for (const name of ["阿青", "小林", "小周", "小陈", "小赵"]) {
    await page.getByLabel("新玩家昵称").fill(name);
    await dialog().getByRole("button", { name: "添加", exact: true }).click();
  }
  assert.equal(
    await dialog().locator('.player-option[aria-pressed="true"]').count(),
    5,
  );
  assert.equal(await byRole("button", "创建并进入房间").isDisabled(), true);
  await click("＋ 新建方案");
  await click("填入示例");
  await click("保存积分方案");
  await click("创建并进入房间");
  await click("＋ 记录新一局");
  const original = await db();
  const ids = original.players.map((p) => p.id);
  await page.getByLabel("选择皇帝").selectOption(ids[0]);
  assert.equal(
    await page
      .getByLabel("选择侍卫")
      .locator(`option[value="${ids[0]}"]`)
      .count(),
    1,
  );
  await page.getByLabel("选择侍卫").selectOption(ids[1]);
  for (const name of ["阿青", "小林"])
    await dialog()
      .locator(".order-players button")
      .filter({ hasText: name })
      .click();
  assert.equal(
    await dialog().locator(".order-players button:disabled").count(),
    2,
  );
  await click("↶ 撤销上一步");
  assert.equal(
    await dialog().locator(".order-players button:disabled").count(),
    1,
  );
  for (const name of ["小林", "小周", "小陈", "小赵"])
    await dialog()
      .locator(".order-players button")
      .filter({ hasText: name })
      .click();
  await page.getByLabel("阿青最终分").fill("4");
  await page.getByLabel("手动改分原因").fill("测试奖励一分");
  await click("预览本局结果");
  await click("确认保存本局");
  let data = await db();
  assert.equal(data.rounds[0].finalScores[ids[0]], 4);
  assert.equal(data.rounds[0].autoScores[ids[0]], 3);
  await screenshot("desktop-room");
  await page.reload();
  await page.locator(".room-card").first().click();
  assert.match(await page.locator(".leaderboard").innerText(), /阿青/);
  await click("修改记录");
  await click("重新排序");
  for (const name of ["小周", "小陈", "小赵", "阿青", "小林"])
    await dialog()
      .locator(".order-players button")
      .filter({ hasText: name })
      .click();
  await page.getByLabel("历史修改原因").fill("纠正出牌顺序");
  await click("预览本局结果");
  await click("确认保存修改");
  data = await db();
  assert.equal(data.rounds[0].outcome, "civilian");
  assert.equal(data.rounds[0].revisions.length, 1);
  assert.equal(data.rounds[0].finalScores[ids[0]], -3);
  await click("更换玩家");
  await dialog().locator(".player-option").filter({ hasText: "小赵" }).click();
  await page.getByLabel("新玩家昵称").fill("小吴");
  await dialog().getByRole("button", { name: "添加", exact: true }).click();
  await click("确认上场名单");
  await click("房间设置");
  await page.getByLabel("计分模式").selectOption("combined");
  await click("修改分值并创建新版本");
  await page.getByLabel("头科加成").fill("5");
  await page.getByLabel("倍率", { exact: true }).fill("2");
  await click("保存为新版本");
  await click("保存房间设置");
  await click("＋ 记录新一局");
  await page.getByLabel("选择皇帝").selectOption(ids[0]);
  await page.getByLabel("选择侍卫").selectOption(ids[1]);
  for (const name of ["阿青", "小林", "小周", "小陈", "小吴"])
    await dialog()
      .locator(".order-players button")
      .filter({ hasText: name })
      .click();
  await click("预览本局结果");
  await click("确认保存本局");
  data = await db();
  assert.equal(data.rounds[1].scheme.version, 2);
  assert.equal(data.rounds[1].mode, "combined");
  assert.equal(data.rounds[1].autoScores[ids[0]], 16);
  assert.ok(!data.rounds[1].playerIds.includes(ids[4]));
  assert.equal(data.rounds[0].scheme.version, 1);
  await click("全部参与者");
  assert.equal(await page.locator(".leaderboard tbody tr").count(), 6);
  await page
    .locator(".round-card")
    .filter({ hasText: "第 1 局" })
    .getByRole("button", { name: "撤销对局", exact: true })
    .click();
  await page.getByLabel("撤销原因").fill("误记测试局");
  await click("保存");
  data = await db();
  assert.ok(data.rounds[0].revokedAt);
  assert.equal(data.rounds.length, 2);
  await click("暂停房间");
  assert.equal(await byRole("button", "＋ 记录新一局").isDisabled(), true);
  await click("恢复游戏");
  await page.setViewportSize({ width: 390, height: 844 });
  await screenshot("mobile-room");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "mobile room must not overflow",
  );
  await click("＋ 记录新一局");
  await screenshot("mobile-round-editor");
  assert.ok(
    await page.evaluate(
      () =>
        document.querySelector(".modal").scrollWidth <=
        document.querySelector(".modal").clientWidth,
    ),
    "mobile dialog must not overflow",
  );
  await click("关闭");
  await click("结束房间");
  await click("确认结束");
  assert.equal(await byRole("button", "＋ 记录新一局").isDisabled(), true);
  assert.equal(
    await page
      .getByRole("heading", { name: "本场结算报告", exact: true })
      .count(),
    1,
  );
  await page
    .locator(".leaderboard .player-link")
    .filter({ hasText: "阿青" })
    .click();
  assert.match(await page.locator(".metric-grid").innerText(), /16/);
  await screenshot("mobile-profile");
  await page.reload();
  await screenshot("mobile-home");
  assert.equal((await db()).rooms[0].status, "ended");
  await page.setViewportSize({ width: 1440, height: 1050 });
  await screenshot("desktop-home");
  // Actual cross-tab notification: a stale tab cannot overwrite the newer revision.
  const second = await context.newPage();
  await second.goto("http://localhost:5173");
  await page
    .getByRole("navigation")
    .getByRole("button")
    .filter({ hasText: "玩家库" })
    .click();
  await click("＋ 添加玩家");
  await page.getByLabel("玩家昵称").fill("并发测试");
  await click("保存");
  await second
    .getByText("另一标签页的数据已变化，请刷新以载入最新记录。", {
      exact: false,
    })
    .waitFor();
  await second.close();
  await page.setViewportSize({ width: 320, height: 700 });
  await page
    .getByRole("navigation")
    .getByRole("button")
    .filter({ hasText: "概览" })
    .click();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "320px home must not overflow",
  );
  await click("＋ 创建新房间");
  assert.ok(
    await page.evaluate(
      () =>
        document.querySelector(".modal").scrollWidth <=
        document.querySelector(".modal").clientWidth,
    ),
    "320px room form must not overflow",
  );
  await click("关闭");
  assert.deepEqual(errors, [], "browser should have no unhandled errors");
  console.log(
    "PASS: desktop/mobile full flow, roles/order/undo, manual scores, reload, history edit, replacement, scheme v2, revoke, leaderboard, profile, pause/end, cross-tab guard; zero browser errors.",
  );
} finally {
  await browser.close();
}
