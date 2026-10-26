import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const origin = "http://127.0.0.1:5178";
const captureDir = process.argv[2];
if (captureDir) await mkdir(captureDir, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const capture = async (name, fullPage = false) => {
    if (!captureDir) return;
    await page.addStyleTag({ content: ".toast { display: none !important; }" });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(captureDir, name), fullPage });
  };
  const noOverflow = async label => {
    const result = await page.evaluate(() => ({ viewport: innerWidth,
      page: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
    assert.ok(result.page <= result.viewport + 1 && result.body <= result.viewport + 1,
      `${label} overflows: ${JSON.stringify(result)}`);
  };

  await page.goto(origin);
  await page.locator(".catalog-game-card").filter({ hasText: "够级" }).click();
  await page.getByRole("heading", { name: "够级", exact: true }).waitFor();
  assert.equal(await page.locator(".gouji-app .metric").count(), 3);
  await noOverflow("desktop home");
  await capture("01-home-pc.png", true);

  await page.getByRole("button", { name: "＋ 创建新房间" }).click();
  const dialog = page.getByRole("dialog", { name: "创建够级房间" });
  await dialog.waitFor();
  assert.equal(await dialog.locator(".gouji-create-section").count(), 3);
  await noOverflow("desktop create");
  await capture("02-create-pc.png");
  if (captureDir) {
    await dialog.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await capture("02b-create-pc-bottom.png");
    await dialog.evaluate(element => { element.scrollTop = 0; });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow("mobile create");
  await capture("05-create-mobile.png");
  const scroll = await dialog.evaluate(element => { element.scrollTop = element.scrollHeight;
    return { height: element.scrollHeight, viewport: element.clientHeight, top: element.scrollTop }; });
  assert.ok(scroll.height > scroll.viewport && scroll.top > 0, "mobile create dialog must scroll internally");
  await dialog.getByRole("button", { name: "创建并进入房间" }).scrollIntoViewIfNeeded();
  await capture("06-create-mobile-bottom.png");
  await dialog.evaluate(element => { element.scrollTop = 0; });
  await page.evaluate(() => {
    const player = document.querySelector(".gouji-player-picker .player-option > span:nth-child(2)");
    if (player) player.textContent = "超长昵称".repeat(22);
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(`long text create ${width}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByRole("button", { name: "关闭" }).click();
  await noOverflow("mobile home");
  await capture("04-home-mobile.png");

  await page.locator(".gouji-app .room-card").filter({ hasText: "够级本地演示房间" }).click();
  await page.getByRole("heading", { name: "够级本地演示房间" }).waitFor();
  await noOverflow("mobile room");
  await capture("07-room-mobile.png");
  if (captureDir) {
    const hideNavigation = await page.addStyleTag({ content: ".sidebar { visibility: hidden !important; }" });
    await page.locator(".gouji-room-lineup").screenshot({ path: join(captureDir, "08-federations-mobile.png") });
    await hideNavigation.evaluate(element => element.remove());
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await noOverflow("desktop room");
  await capture("03-room-pc.png", true);
  await page.locator(".gouji-history-entry > summary").click();
  await page.getByRole("button", { name: /第1组/ }).last().click();
  await page.getByRole("button", { name: "＋ 记录第1局" }).waitFor();
  await page.getByRole("button", { name: "＋ 记录第1局" }).click();
  for (let index = 0; index < 6; index++) await page.locator(".gouji-player-buttons button").nth(index).click();
  await page.evaluate(() => {
    const nickname = "超长昵称".repeat(22);
    const player = document.querySelector(".gouji-player-name");
    const rank = document.querySelector(".gouji-rank-slots strong");
    if (player) player.textContent = nickname;
    if (rank) rank.textContent = nickname;
  });
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(`long text round ${width}`);
  }

  await page.getByRole("button", { name: /返回分组/ }).click();
  await page.getByRole("button", { name: /返回房间/ }).click();
  await page.evaluate(() => {
    const nickname = "超长昵称".repeat(22);
    const member = document.querySelector(".gouji-member-list strong");
    const title = document.querySelector(".gouji-app h1");
    const progress = document.querySelector(".gouji-progress-link small");
    if (member) member.textContent = nickname;
    if (title) title.textContent = nickname;
    if (progress) progress.textContent = nickname;
  });
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(`long text room ${width}`);
  }
  await page.getByRole("button", { name: /返回够级/ }).click();
  await page.getByRole("button", { name: "＋ 创建新房间" }).click();
  const newRoom = page.getByRole("dialog", { name: "创建够级房间" });
  await newRoom.getByLabel("房间名称").fill("布局回归新房间");
  for (let index = 0; index < 6; index++)
    await newRoom.locator(".gouji-player-picker .player-option").nth(index).click();
  assert.match(await newRoom.innerText(), /已选 6 \/ 6/);
  await newRoom.getByLabel("每组常规局数").selectOption("2");
  await newRoom.getByRole("button", { name: "创建并进入房间" }).click();
  await page.getByRole("heading", { name: "布局回归新房间" }).waitFor();
  await noOverflow("new room at 320px");
  assert.deepEqual(errors, []);
  console.log("PASS: Gouji home/create/room layouts, room creation, nested history, mobile dialog scrolling and long-text overflow.");
} finally {
  await browser.close();
}
