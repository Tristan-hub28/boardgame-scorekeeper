// Layout and interaction smoke test against the built site and a mocked API.
// No production credentials or cloud data are used.
import assert from "node:assert/strict";
import { preview } from "vite";
import { chromium } from "playwright-core";
import { emptyDatabase } from "../src/domain/store.ts";

const origin = "http://127.0.0.1:5178";
const site = await preview({ configFile: false, preview: { host: "127.0.0.1", port: 5178, strictPort: true } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ locale: "zh-CN" });
  const page = await context.newPage();
  const json = (route, body, status = 200, headers = {}) => route.fulfill({
    status, contentType: "application/json", body: JSON.stringify(body), headers,
  });
  let loggedIn = false, failFullExport = false;
  await context.route(`${origin}/api/**`, route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === "/api/auth/login") { loggedIn = true; return json(route, {
      authenticated: true, csrfToken: "mock-csrf", expiresAt: new Date(Date.now() + 3600000).toISOString(),
    }, 200, { "Set-Cookie": "scorekeeper_session=mock; Path=/; HttpOnly; SameSite=Lax" }); }
    if (path === "/api/auth/session") return loggedIn ? json(route, {
      authenticated: true, csrfToken: "mock-csrf", expiresAt: new Date(Date.now() + 3600000).toISOString(),
    }) : json(route, { error: "UNAUTHORIZED", message: "请先登录" }, 401);
    if (path === "/api/data") return json(route, emptyDatabase());
    if (path.endsWith("/data")) return json(route, { revision: 0, players: [], schemes: [], rooms: [], groups: [], rounds: [] });
    if (path === "/api/backup/full") return failFullExport
      ? json(route, { error: "EXPORT_FAILED", message: "云端备份失败" }, 500)
      : json(route, { format: "tongzhuo-full-backup", formatVersion: 1, counts: { rooms: 0, players: 0, rounds: 0 } });
    if (path === "/api/backup/full/preview") {
      const mode = request.postDataJSON().mode;
      return json(route, { counts: { rooms: 4, players: 8, rounds: 12,
        games: { baohuang: 1, gouji: 1, guandan: 1, doudizhu: 1 } },
        createdAt: new Date().toISOString(), mode, revision: 0, duplicateRooms: 2,
        newRooms: 2, replaceRooms: mode === "overwrite" ? 2 : 0,
        removeRooms: mode === "overwrite" ? 1 : 0, newRounds: 5, skippedRows: 7,
        conflicts: [], beforeHash: "a".repeat(64) });
    }
    if (path === "/api/backup/full/prepare") return json(route, { token: "mock-token",
      expiresAt: new Date(Date.now() + 3600000).toISOString(), before: { mock: true },
      preview: { counts: { rooms: 4, players: 8, rounds: 12,
        games: { baohuang: 1, gouji: 1, guandan: 1, doudizhu: 1 } },
        createdAt: new Date().toISOString(), mode: request.postDataJSON().mode,
        revision: 0, duplicateRooms: 2, newRooms: 2, replaceRooms: 2, removeRooms: 1,
        newRounds: 5, skippedRows: 7, conflicts: [], beforeHash: "a".repeat(64) } });
    return json(route, { error: "NOT_FOUND", message: "mock route missing" }, 404);
  });
  await page.goto(origin);
  if (await page.getByLabel("内测访问密码").isVisible()) {
    await page.getByLabel("内测访问密码").fill("layout-test");
    await page.getByRole("button", { name: "进入计分器" }).click();
  }
  await page.getByRole("button", { name: /设置/ }).click();
  await page.getByRole("heading", { name: "恢复全部数据" }).waitFor();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "备份全部数据" }).click();
  const saved = await downloadEvent;
  assert.match(saved.suggestedFilename(), /^boardgame-full-backup-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.json$/);
  await page.getByText("请查看浏览器下载列表", { exact: false }).waitFor();
  failFullExport = true;
  await page.getByRole("button", { name: "备份全部数据" }).click();
  await page.getByRole("alert").filter({ hasText: "备份失败：云端备份失败" }).waitFor();
  failFullExport = false;
  await page.getByLabel("选择备份文件").first().setInputFiles({
    name: "boardgame-full-backup-test.json", mimeType: "application/json", buffer: Buffer.from("{}"),
  });
  await page.getByRole("heading", { name: "恢复预览" }).waitFor();
  const widths = [320, 375, 390, 430, 768, 1024, 1440, 1920];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    const result = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
      badControls: [...document.querySelectorAll(".data-panel button, .data-panel input, .data-panel select")]
        .filter(element => { const r = element.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > innerWidth + 1); })
        .map(element => element.outerHTML.slice(0, 120)),
    }));
    assert.ok(result.documentWidth <= result.viewportWidth + 1, `${width}px horizontal overflow: ${JSON.stringify(result)}`);
    assert.deepEqual(result.badControls, [], `${width}px clipped controls`);
  }
  await page.getByLabel("恢复模式").selectOption("overwrite");
  await page.getByText("删除备份中不存在的 1 个现有房间", { exact: false }).waitFor();
  await page.getByRole("button", { name: "生成最终预览" }).click();
  await page.getByRole("button", { name: "下载当前云端安全备份" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "确认恢复" }).isDisabled(), true);
  console.log("PASS: full backup restore preview, overwrite confirmation and 320–1920px layout");
  await context.close();
} finally {
  await browser?.close();
  await new Promise(resolve => site.httpServer.close(resolve));
}
