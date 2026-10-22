import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";
import {
  addPlayer,
  createRoom,
  emptyDatabase,
  saveRound,
} from "../src/domain/store";
import type { Scheme } from "../src/domain/types";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE
    ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href
    : "playwright"
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 1050 },
  locale: "zh-CN",
});
const errors: string[] = [];
page.on("pageerror", (e: Error) => errors.push(e.message));
const db = emptyDatabase();
const ids = ["阿青", "小林", "小周", "小陈", "小赵", "未上场"].map(
  (name) => addPlayer(db, name).id,
);
const scheme: Scheme = {
  id: "qa-ranking",
  version: 1,
  name: "排行榜测试方案",
  gameType: "baohuang",
  createdAt: "2026-09-01T00:00:00Z",
  base: {
    royal: { emperor: 3, guard: 3, civilian: -2 },
    draw: { emperor: 0, guard: 0, civilian: 0 },
    civilian: { emperor: -3, guard: -3, civilian: 2 },
  },
  bonuses: [0, 0, 0, 0, 0],
  adjustments: { emperor: 0, guard: 0, civilian: 0 },
  multiplier: 1,
  solo: {
    base: {
      royal: { emperor: 8, civilian: -2 },
      draw: { emperor: 0, civilian: 0 },
      civilian: { emperor: -8, civilian: 2 },
    },
    adjustments: { emperor: 0, civilian: 0 },
  },
};
db.schemes.push(scheme);
const room = createRoom(db, "聚会一", ids.slice(0, 5), scheme, "standard");
const room2 = createRoom(db, "聚会二", ids.slice(0, 5), scheme, "standard");
const old = saveRound(db, room.id, {
  emperorId: ids[0],
  guardId: ids[1],
  order: ids.slice(0, 5),
  adjustmentReason: "",
});
old.createdAt = "2026-09-30T15:59:59Z";
const solo = saveRound(db, room.id, {
  emperorId: ids[2],
  guardId: ids[2],
  order: [ids[2], ids[0], ids[1], ids[3], ids[4]],
  adjustmentReason: "",
});
solo.createdAt = "2026-09-30T16:00:00Z";
const last = saveRound(db, room2.id, {
  emperorId: ids[3],
  guardId: ids[4],
  order: [ids[3], ids[4], ...ids.slice(0, 3)],
  adjustmentReason: "",
});
last.createdAt = "2026-10-31T16:00:00Z";
db.players[4].active = false;
const nav = (name: string) =>
  page
    .getByRole("navigation")
    .getByRole("button")
    .filter({ hasText: name })
    .click();
const click = (name: string) =>
  page.getByRole("button", { name, exact: true }).click();
const category = (name: string) =>
  page.locator(".ranking-category").filter({ hasText: name }).click();
const firstRow = () => page.locator(".global-leaderboard tbody tr").first();
try {
  await mkdir("test-results", { recursive: true });
  await page.goto("http://localhost:5173/");
  await nav("排行榜");
  assert.equal(
    await page.getByRole("heading", { name: "排行榜等待第一局" }).count(),
    1,
  );
  // Only this isolated test context receives fixture data.
  await page.evaluate(
    (data: unknown) =>
      localStorage.setItem("tongzhuo.scorekeeper.v1", JSON.stringify(data)),
    db,
  );
  await page.reload();
  await nav("排行榜");
  assert.equal(
    await page.getByRole("navigation").getByRole("button").count(),
    4,
  );
  assert.equal(await page.locator(".global-leaderboard tbody tr").count(), 5);
  assert.match(await firstRow().innerText(), /小周/);
  assert.match(await firstRow().innerText(), /\+4/);
  await page.screenshot({
    path: "test-results/rankings-desktop.png",
    fullPage: true,
  });
  await category("胜率排行");
  assert.equal(await page.locator(".global-rank.place-1").count(), 5);
  assert.match(await firstRow().innerText(), /33.3%/);
  await category("登基排行");
  assert.equal(await page.locator(".global-rank.place-1").count(), 3);
  await category("忠诚排行");
  assert.equal(await page.locator(".global-rank.place-1").count(), 3);
  await click("月榜");
  await page.getByLabel("统计月份").fill("2026-10");
  assert.match(await firstRow().innerText(), /小周/);
  assert.match(await firstRow().innerText(), /1 次/);
  await category("积分排行");
  assert.match(await firstRow().innerText(), /\+8/);
  await category("胜率排行");
  assert.match(await firstRow().innerText(), /100.0%/);
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.screenshot({
    path: "test-results/rankings-tablet.png",
    fullPage: true,
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "test-results/rankings-mobile.png",
    fullPage: true,
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 320, height: 700 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByLabel("统计月份").fill("2026-08");
  assert.equal(
    await page.getByRole("heading", { name: "这个月还没有有效对局" }).count(),
    1,
  );
  await page.getByLabel("统计月份").fill("2026-09");
  await category("积分排行");
  assert.equal(await page.locator(".global-rank.place-1").count(), 2);
  await click("总榜");
  assert.match(await firstRow().innerText(), /小周/);
  await firstRow().getByRole("button").click();
  assert.equal(
    await page.getByRole("heading", { name: "小周", exact: true }).count(),
    1,
  );
  // UI edits and revocation must propagate immediately to the new navigation page.
  await nav("历史战绩");
  const originalCard = page
    .locator(".round-card")
    .filter({ hasText: "聚会一" })
    .filter({ hasText: /第 1 局/ });
  await originalCard.getByRole("button", { name: "修改记录" }).click();
  await page.getByLabel("阿青最终分").fill("20");
  await page.getByLabel("手动改分原因").fill("补记分数");
  await page.getByLabel("历史修改原因").fill("修正九月分数");
  await click("预览本局结果");
  await click("确认保存修改");
  await nav("排行榜");
  assert.match(await firstRow().innerText(), /阿青/);
  assert.match(await firstRow().innerText(), /\+16/);
  await click("月榜");
  await page.getByLabel("统计月份").fill("2026-09");
  assert.match(await firstRow().innerText(), /\+20/);
  await nav("历史战绩");
  await originalCard.getByRole("button", { name: "撤销对局" }).click();
  await page.getByLabel("撤销原因").fill("测试撤销");
  await click("保存");
  await nav("排行榜");
  await click("月榜");
  await page.getByLabel("统计月份").fill("2026-09");
  assert.equal(
    await page.getByRole("heading", { name: "这个月还没有有效对局" }).count(),
    1,
  );
  await page.reload();
  await nav("排行榜");
  assert.match(await firstRow().innerText(), /小周/);
  assert.match(await firstRow().innerText(), /\+6/);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: four ranking boards, all-time/month filters, Shanghai date boundaries, ties, solo counts, empty states, profile link, edits/revocation/reload, desktop/tablet/320px navigation; zero browser errors.",
  );
} finally {
  await browser.close();
}
