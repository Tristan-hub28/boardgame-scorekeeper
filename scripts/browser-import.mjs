// Real import planner + PostgreSQL transactions behind an isolated browser API adapter.
// No .env file, Supabase connection, production cookie or production data is used.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { localDatabase } from "../tests/local-database.ts";
import { importFixture } from "../tests/import-fixture.ts";
import { loadDatabase } from "../server/database.ts";
import { loadBackup } from "../server/backup.ts";
import { executeCommand } from "../server/http.ts";
import { previewImport, prepareImport, commitImport, importResult } from "../server/import-service.ts";
import { ApiError } from "../server/commands.ts";

process.env.AUTH_SECRET = randomBytes(32).toString("hex");
const { client, engine } = await localDatabase();
const origin = "http://127.0.0.1:5175";
const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-import-${process.pid}`,
  server: { host: "127.0.0.1", port: 5175, strictPort: true } });
const session = { token: "browser-import-session", csrfToken: "browser-import-csrf", expiresAt: "2030-01-01T00:00:00.000Z" };
let browser, failAfterCommit = false, conflictBeforeCommit = false;
let chain = Promise.resolve();
function transaction(work) {
  const result = chain.then(async () => {
    await client.query("BEGIN");
    try { const value = await work(); await client.query("COMMIT"); return value; }
    catch (e) { await client.query("ROLLBACK"); throw e; }
  });
  chain = result.catch(() => {}); return result;
}
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440,height: 1050 },locale:"zh-CN" });
  const page = await context.newPage(); const errors = [];
  page.on("pageerror",e => errors.push(e.message));
  await context.route(`${origin}/api/**`,async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const json = (data,status=200,headers={}) => route.fulfill({ status,contentType:"application/json",body:JSON.stringify(data),headers });
    if (path === "/api/auth/login") return json({ authenticated:true,...session },200,{ "Set-Cookie":"scorekeeper_session=import-test; Path=/; HttpOnly; SameSite=Strict" });
    if (!req.headers().cookie?.includes("scorekeeper_session=import-test")) return json({ error:"UNAUTHORIZED",message:"请先登录" },401);
    if (path === "/api/auth/session") return json({ authenticated:true,...session });
    if (req.method() === "POST" && req.headers()["x-csrf-token"] !== session.csrfToken) return json({ error:"INVALID_CSRF",message:"CSRF 无效" },403);
    try {
      if (path === "/api/data") return json(await transaction(() => loadDatabase(client)));
      if (path === "/api/export") return json(await transaction(() => loadBackup(client)));
      if (path === "/api/import/result") return json({ report: await transaction(() => importResult(client,new URL(req.url()).searchParams.get("requestId"),session)) });
      const input = req.postDataJSON();
      if (path === "/api/import/preview") return json(await transaction(() => previewImport(client,input)));
      if (path === "/api/import/prepare") return json(await transaction(() => prepareImport(client,input,session)));
      if (path === "/api/import/commit") {
        if (conflictBeforeCommit) {
          conflictBeforeCommit = false;
          await transaction(async () => executeCommand(client,{ requestId:randomUUID(),expectedRevision:(await loadDatabase(client)).revision,command:{ action:"player.add",payload:{ name:"其他设备新增" } } }));
        }
        const result = await transaction(() => commitImport(client,input,session));
        if (failAfterCommit) { failAfterCommit = false; return route.abort("failed"); }
        return json(result);
      }
      return json({error:"NOT_FOUND",message:"未知接口"},404);
    } catch (e) { return json({error:e instanceof ApiError ? e.code : "INVALID_BACKUP",message:e.message},e instanceof ApiError ? e.status : 400); }
  });
  const button = name => page.getByRole("button",{ name,exact:true });
  const upload = async (data,name="backup.json") => {
    await page.getByLabel("选择备份文件").setInputFiles([]);
    await page.getByLabel("选择备份文件").setInputFiles({ name,mimeType:"application/json",buffer:Buffer.from(typeof data === "string" ? data : JSON.stringify(data)) });
  };
  const finalPreview = async () => {
    await button("生成最终预览与导入前备份").click();
    await page.getByText("确认前，请先保存当前云端备份",{exact:true}).waitFor();
    assert.equal(await button("确认导入").isDisabled(),true);
    const download = page.waitForEvent("download");
    await button("下载导入前备份").click(); await download;
    await page.getByLabel("我已保存备份，并确认以上新增、恢复和跳过选择").check();
  };
  await page.goto(origin);
  await page.getByLabel("内测访问密码").fill("isolated test password"); await button("进入计分器").click();
  await page.getByRole("navigation").getByRole("button",{name:/设置/}).click();
  const source = importFixture();
  await upload(source,"不是靠扩展名识别.txt");
  await page.getByRole("heading",{name:"验证结果",exact:true}).waitFor();
  assert.equal((await transaction(() => loadDatabase(client))).rounds.length,0);
  await finalPreview();
  failAfterCommit = true;
  await button("确认导入").click();
  await page.getByText("正在等待本次导入结果",{exact:true}).waitFor();
  await page.getByRole("alert").filter({hasText:/网络/}).waitFor();
  assert.equal((await transaction(() => loadDatabase(client))).rounds.length,1);
  // Reload recovers the exact pending request from tab-scoped storage.
  await page.reload();
  await page.getByRole("navigation").getByRole("button",{name:/设置/}).click();
  await button("查询导入结果").click();
  await page.getByRole("heading",{name:"导入完成",exact:true}).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("tongzhuo.pending-import.v1")),null);
  await upload(source);
  await page.getByRole("heading",{name:"验证结果",exact:true}).waitFor();
  await finalPreview(); await button("确认导入").click();
  await page.getByRole("heading",{name:"导入完成",exact:true}).waitFor();
  assert.equal((await transaction(() => loadDatabase(client))).revision,1);
  assert.match(await page.locator(".import-report").innerText(),/重复跳过 10 项/);

  const changed = structuredClone(source), p = changed.data.players[0]; p.name = "恢复后的昵称";
  await upload(changed); await page.getByLabel(`处理 player:${p.id}`).waitFor();
  assert.equal(await page.getByLabel(`处理 player:${p.id}`).inputValue(),"keep");
  await page.getByLabel(`处理 player:${p.id}`).selectOption("replace");
  assert.equal(await button("生成最终预览与导入前备份").isDisabled(),true);
  assert.notEqual((await transaction(() => loadDatabase(client))).players.find(x => x.id===p.id).name,p.name);
  await button("重新读取云端并验证").click(); await finalPreview(); await button("确认导入").click();
  await page.getByRole("heading",{name:"导入完成",exact:true}).waitFor();
  assert.equal((await transaction(() => loadDatabase(client))).players.find(x => x.id===p.id).name,p.name);

  const suspected = structuredClone(changed), r = suspected.data.rounds[0], oldId = r.id;
  r.id = randomUUID(); r.number=2; suspected.references.rounds[r.id]=suspected.references.rounds[oldId]; delete suspected.references.rounds[oldId];
  await upload(suspected); await page.getByLabel(`处理 round:${r.id}`).waitFor();
  assert.equal(await button("生成最终预览与导入前备份").isDisabled(),true);
  await page.getByLabel(`处理 round:${r.id}`).selectOption("add");
  await button("重新读取云端并验证").click(); await finalPreview();
  conflictBeforeCommit = true; await button("确认导入").click();
  await page.getByRole("alert").filter({hasText:/云端数据已改变/}).waitFor();
  assert.equal((await transaction(() => loadDatabase(client))).rounds.length,1);
  await button("重新读取云端并验证").click(); await finalPreview(); await button("确认导入").click();
  await page.getByRole("heading",{name:"导入完成",exact:true}).waitFor();
  assert.equal((await transaction(() => loadDatabase(client))).rounds.length,2);
  const beforeBad = (await transaction(() => loadDatabase(client))).revision;
  await upload('{"schemaVersion":99}',"corrupt.json");
  await page.getByRole("alert").waitFor(); assert.equal((await transaction(() => loadDatabase(client))).revision,beforeBad);
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),"mobile settings must not overflow");
  assert.deepEqual(errors,[]);
  console.log("PASS: import UI with real local PostgreSQL: file validation, no writes during preview, pre-backup gate, lost response + reload recovery, duplicate skip, conflict replacement, suspected duplicate, concurrent revision, corrupt file and mobile layout.");
} finally {
  if (browser) await browser.close();
  await chain; await engine.close(); await vite.close();
}
