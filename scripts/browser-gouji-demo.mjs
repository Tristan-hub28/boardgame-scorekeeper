import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const origin = "http://127.0.0.1:5178";
const browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await page.goto(origin);
  await page.locator(".catalog-game-card").filter({ hasText: "够级" }).click();
  await page.getByRole("button", { name: /够级本地演示房间/ }).click();
  await page.getByRole("button", { name: /第1组/ }).click();
  await page.getByRole("button", { name: "＋ 记录第1局" }).click();
  for (let index = 0; index < 6; index++) await page.locator(".gouji-player-buttons button").nth(index).click();
  await page.getByRole("button", { name: "核对本局" }).click();
  await page.getByRole("button", { name: "确认本局" }).click();
  await page.getByRole("heading", { name: "甲联邦获胜" }).waitFor();
  const data = await (await page.request.get(`${origin}/api/gouji/data`)).json();
  assert.equal(data.rounds.length, 1);
  assert.equal(data.groups[0].result.status, "settled");
  console.log("PASS: local demo opens in a normal browser and saves a Gouji round in memory.");
} finally {
  await browser.close();
}
