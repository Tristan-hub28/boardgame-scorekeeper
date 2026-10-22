// Independent browser context: test data never touches the user's browser profile.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE
    ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href
    : "playwright"
);
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
  headless: true,
});
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  locale: "zh-CN",
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const dialog = () => page.getByRole("dialog");
const db = () =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem("tongzhuo.scorekeeper.v1")),
  );
const names = ["独保甲", "平民乙", "平民丙", "平民丁", "平民戊"];
async function orderPlayers(order) {
  for (const name of order)
    await dialog()
      .locator(".order-players button")
      .filter({ hasText: name })
      .click();
}
async function save() {
  await click("预览本局结果");
  await click("确认保存本局");
}
try {
  await mkdir("test-results", { recursive: true });
  await page.goto("http://localhost:5173/");
  await click("＋ 创建新房间");
  for (const name of names) {
    await page.getByLabel("新玩家昵称").fill(name);
    await dialog().getByRole("button", { name: "添加", exact: true }).click();
  }
  await click("＋ 新建方案");
  await click("填入示例");
  await click("保存积分方案");
  await click("创建并进入房间");
  const ids = (await db()).players.map((p) => p.id);
  await click("＋ 记录新一局");
  await page.getByLabel("选择皇帝").selectOption(ids[0]);
  await page.getByLabel("选择侍卫").selectOption(ids[1]);
  await orderPlayers(names);
  await save();
  // Existing normal scheme cannot silently generate solo scores.
  await click("＋ 记录新一局");
  await page.getByLabel("选择皇帝").selectOption(ids[0]);
  await page.getByLabel("选择侍卫").selectOption(ids[0]);
  await orderPlayers(names);
  assert.equal(
    await page
      .getByRole("button", { name: "预览本局结果", exact: true })
      .isDisabled(),
    true,
  );
  assert.match(await dialog().innerText(), /尚未配置独保积分/);
  assert.match(await dialog().innerText(), /独保胜/);
  await click("关闭");
  await click("房间设置");
  await click("修改分值并创建新版本");
  await page.getByLabel("配置独保积分", { exact: true }).check();
  assert.equal(
    await dialog()
      .locator("form")
      .evaluate((form) => form.checkValidity()),
    false,
  );
  for (const [outcome, scores] of [
    ["独保胜", [8, -2]],
    ["独保平", [0, 0]],
    ["独保负", [-8, 2]],
  ]) {
    await page
      .getByLabel(`${outcome}独保玩家基础分`, { exact: true })
      .fill(String(scores[0]));
    await page
      .getByLabel(`${outcome}每位平民基础分`, { exact: true })
      .fill(String(scores[1]));
  }
  await page.getByLabel("独保玩家特殊调整", { exact: true }).fill("1");
  await page.getByLabel("独保局平民特殊调整", { exact: true }).fill("-0.5");
  assert.ok(
    await dialog().evaluate((el) => el.scrollWidth <= el.clientWidth),
    "solo scheme must fit mobile",
  );
  await page.screenshot({ path: "test-results/solo-settings-mobile.png" });
  await click("保存为新版本");
  await click("保存房间设置");
  const outcomes = ["royal", "draw", "civilian", "civilian", "civilian"];
  for (let rank = 0; rank < 5; rank++) {
    await click("＋ 记录新一局");
    await page.getByLabel("选择皇帝").selectOption(ids[0]);
    await page.getByLabel("选择侍卫").selectOption(ids[0]);
    const order = names.slice(1);
    order.splice(rank, 0, names[0]);
    await orderPlayers(order);
    assert.equal(await dialog().locator(".order-players button").count(), 5);
    if (rank === 0) {
      await page.getByLabel("独保甲最终分").fill("9");
      await page.getByLabel("手动改分原因").fill("独保测试奖励一分");
      await page.screenshot({ path: "test-results/solo-round-mobile.png" });
    }
    await save();
    const r = (await db()).rounds.at(-1);
    assert.equal(r.emperorId, r.guardId);
    assert.equal(r.outcome, outcomes[rank]);
    assert.equal(r.autoScores[ids[0]], rank === 0 ? 8 : rank === 1 ? 0 : -8);
  }
  let data = await db();
  assert.equal(data.rounds[0].scheme.solo, undefined);
  assert.equal(data.rounds[0].finalScores[ids[0]], 3);
  assert.equal(data.rounds.length, 6);
  await page
    .locator(".round-card")
    .filter({ hasText: "第 6 局" })
    .getByRole("button", { name: "修改记录", exact: true })
    .click();
  assert.equal(
    await page.getByLabel("选择皇帝").inputValue(),
    await page.getByLabel("选择侍卫").inputValue(),
  );
  await click("重新排序");
  await orderPlayers(names);
  await page.getByLabel("历史修改原因").fill("独保其实头科");
  await click("预览本局结果");
  await click("确认保存修改");
  data = await db();
  assert.equal(data.rounds[5].outcome, "royal");
  assert.equal(data.rounds[5].revisions[0].previous.outcome, "civilian");
  await page
    .locator(".round-card")
    .filter({ hasText: "第 6 局" })
    .getByRole("button", { name: "撤销对局", exact: true })
    .click();
  await page.getByLabel("撤销原因").fill("误录独保");
  await click("保存");
  await click("房间设置");
  await page.getByLabel("计分模式").selectOption("combined");
  await click("修改分值并创建新版本");
  await page.getByLabel("头科加成").fill("5");
  await page.getByLabel("倍率", { exact: true }).fill("2");
  await click("保存为新版本");
  await click("保存房间设置");
  await click("＋ 记录新一局");
  await page.getByLabel("选择皇帝").selectOption(ids[0]);
  await page.getByLabel("选择侍卫").selectOption(ids[0]);
  await orderPlayers(names);
  await save();
  data = await db();
  assert.equal(data.rounds[6].autoScores[ids[0]], 28);
  assert.equal(data.rounds[6].mode, "combined");
  assert.equal(data.rounds[1].autoScores[ids[0]], 8);
  await page.reload();
  await page.locator(".room-card").first().click();
  assert.equal((await db()).rounds.length, 7);
  assert.equal((await db()).rounds[5].revisions.length, 1);
  await click("全部参与者");
  assert.equal(await page.locator(".leaderboard tbody tr").count(), 5);
  await page
    .locator(".leaderboard .player-link")
    .filter({ hasText: names[0] })
    .click();
  assert.match(await page.locator(".metric-grid").innerText(), /6 局/);
  assert.match(
    await page.locator(".metric-grid").innerText(),
    /3 胜 \/ 2 负 \/ 1 平/,
  );
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "solo profile must fit mobile",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: solo configuration required, independent scores, all five ranks, manual edit, scheme versions, combined scoring, audit/edit/revoke, reload, profile and mobile layout; old normal record preserved.",
  );
} finally {
  await browser.close();
}
