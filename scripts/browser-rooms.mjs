// Browser + real local PostgreSQL. Never reads .env.local or connects to production.
import assert from "node:assert/strict";
import { createHash,randomBytes,randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { localDatabase } from "../tests/local-database.ts";
import { importFixture } from "../tests/import-fixture.ts";
import { inferReferences } from "../src/data/backup.ts";
import { loadDatabase } from "../server/database.ts";
import { executeCommand } from "../server/http.ts";
import { prepareImport,commitImport } from "../server/import-service.ts";
import { previewRoomDelete,deleteRoom,roomDeleteResult } from "../server/room-management.ts";
import { ApiError } from "../server/commands.ts";

process.env.AUTH_SECRET=randomBytes(32).toString("hex");
const {client,engine}=await localDatabase();
const session={token:randomBytes(32).toString("base64url"),csrfToken:"browser-rooms-csrf",expiresAt:"2035-01-01T00:00:00.000Z"};
const sha=s=>createHash("sha256").update(s).digest("hex");
await client.query("insert into public.access_sessions(token_hash,csrf_hash,expires_at) values($1,$2,$3)",[sha(session.token),sha(session.csrfToken),session.expiresAt]);
let chain=Promise.resolve();
function tx(work) {
  const result=chain.then(async()=>{await client.query("begin");try{const value=await work();await client.query("commit");return value;}catch(e){await client.query("rollback");throw e;}});
  chain=result.catch(()=>{});return result;
}
const source=importFixture(), target=source.data.rooms[0], round=source.data.rounds[0];
source.formatVersion=2; target.status="ended";target.endedAt="2026-01-05T00:00:00.000Z";
const other=structuredClone(target);other.id=randomUUID();other.name="仍在进行的房间";other.status="active";delete other.endedAt;
source.data.rooms.push(other);source.references=inferReferences(source.data);
await tx(async()=>{const choices={},expectedRevision=0,p=await prepareImport(client,{backup:source,choices,expectedRevision},session);await commitImport(client,{backup:source,choices,expectedRevision,token:p.token,requestId:randomUUID()},session);});
const origin="http://127.0.0.1:5176";
const vite=await createServer({configFile:false,cacheDir:`test-results/vite-rooms-${process.pid}`,server:{host:"127.0.0.1",port:5176,strictPort:true}});
let browser,loseResponse=false,concurrent=false;
try {
  await vite.listen();
  browser=await chromium.launch({executablePath:process.env.EDGE_PATH||"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1050},locale:"zh-CN"});
  const page=await context.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
  await context.route(`${origin}/api/**`,async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const json=(body,status=200,headers={})=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body),headers});
    if(path==="/api/auth/login")return json({authenticated:true,...session},200,{"Set-Cookie":"scorekeeper_session=rooms-test; Path=/; HttpOnly; SameSite=Strict"});
    if(!req.headers().cookie?.includes("scorekeeper_session=rooms-test"))return json({error:"UNAUTHORIZED",message:"请先登录"},401);
    if(path==="/api/auth/session")return json({authenticated:true,...session});
    if(req.method()==="POST"&&req.headers()["x-csrf-token"]!==session.csrfToken)return json({error:"INVALID_CSRF",message:"CSRF 无效"},403);
    try {
      if(path==="/api/data")return json(await tx(()=>loadDatabase(client)));
      if(path==="/api/rooms/delete/result")return json({report:await tx(()=>roomDeleteResult(client,new URL(req.url()).searchParams.get("requestId"),session))});
      const input=req.postDataJSON();
      if(path==="/api/command")return json(await tx(()=>executeCommand(client,{requestId:input.requestId,expectedRevision:input.expectedRevision,command:{action:input.action,payload:input.payload}})));
      if(path==="/api/rooms/delete/preview")return json(await tx(()=>previewRoomDelete(client,input.roomId,session)));
      if(path==="/api/rooms/delete/commit") {
        if(concurrent){concurrent=false;await tx(async()=>executeCommand(client,{requestId:randomUUID(),expectedRevision:(await loadDatabase(client)).revision,command:{action:"room.rename",payload:{roomId:target.id,name:"另一设备修改后的房间"}}}));}
        const result=await tx(()=>deleteRoom(client,input,session));
        if(loseResponse){loseResponse=false;return route.abort("failed");}
        return json(result);
      }
      return json({error:"NOT_FOUND",message:"未知接口"},404);
    }catch(e){return json({error:e instanceof ApiError?e.code:"INVALID_DATA",message:e.message},e instanceof ApiError?e.status:400);}
  });
  const button=name=>page.getByRole("button",{name,exact:true});
  const recent=name=>page.locator(".recent-list button").filter({hasText:name});
  const openBao=()=>page.locator(".catalog-game-card").filter({hasText:"保皇"}).click();
  const home=async()=>{await page.getByRole("navigation").getByRole("button",{name:/房间/}).click();await openBao();};
  await page.goto(origin);await page.getByLabel("内测访问密码").fill("test-password");await button("进入计分器").click();
  await openBao();
  await recent(other.name).click();assert.equal(await button("永久删除房间").count(),0);assert.equal(await button("归档房间").count(),0);
  await home();await recent(target.name).click();
  await page.getByLabel("房间名称",{exact:true}).fill("结束后改名");await button("保存名称").click();
  await page.getByRole("heading",{name:"结束后改名",exact:true}).waitFor();
  await button("归档房间").click();await button("取消归档").waitFor();await home();
  assert.equal(await recent("结束后改名").count(),0);
  await page.getByRole("button",{name:"归档房间（1）",exact:true}).click();await page.locator(".room-card").filter({hasText:"结束后改名"}).click();
  await button("本场排行榜").click();
  const archivedRanking=page.getByRole("dialog",{name:"本场排行榜"});
  await archivedRanking.getByRole("button",{name:"按胜率"}).click();
  await mkdir("test-results/baohuang",{recursive:true});
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${width}: archived ranking overflow`);
    await page.screenshot({path:`test-results/baohuang/match-ranking-${width}.png`,fullPage:false});
  }
  await archivedRanking.getByRole("button",{name:"关闭"}).click();
  await button("取消归档").click();await button("归档房间").waitFor();
  await home();await recent("结束后改名").click();
  await button("永久删除房间").click();await page.getByLabel("输入数字 6 确认").waitFor();
  assert.equal(await button("确认永久删除").isDisabled(),true);
  const codeInput=page.getByLabel("输入数字 6 确认");
  await codeInput.focus();await page.keyboard.type("6");
  assert.equal(await codeInput.inputValue(),"6");
  assert.equal(await codeInput.evaluate(el=>document.activeElement===el),true,"typing must keep focus in confirmation input");
  assert.equal(await page.getByRole("dialog").count(),1,"typing must not close the dialog");
  await codeInput.fill("5");assert.equal(await button("确认永久删除").isDisabled(),true);
  await button("取消").click();assert.equal((await tx(()=>loadDatabase(client))).rooms.length,2);
  await button("永久删除房间").click();await page.getByLabel("输入数字 6 确认").fill("6");
  concurrent=true;await button("确认永久删除").click();await page.getByRole("alert").filter({hasText:/云端数据已改变/}).waitFor();
  assert.equal((await tx(()=>loadDatabase(client))).rooms.length,2);
  await button("重新读取删除影响").click();await page.getByLabel("输入数字 6 确认").waitFor();
  assert.equal(await page.getByLabel("输入数字 6 确认").inputValue(),"");
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"mobile view must fit");
  await page.getByLabel("输入数字 6 确认").fill("6");loseResponse=true;await button("确认永久删除").click();
  await page.getByRole("alert").filter({hasText:/网络/}).waitFor();
  await page.reload();await button("查询删除结果").waitFor();await button("查询删除结果").click();
  await page.getByRole("heading",{name:"房间已永久删除",exact:true}).waitFor();await button("返回房间列表").click();
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("tongzhuo.pending-room-delete.v1")),null);
  const after=await tx(()=>loadDatabase(client));assert.equal(after.rooms.length,1);assert.equal(after.rooms[0].id,other.id);assert.equal(after.rounds.length,0);assert.equal(after.players.length,5);assert.equal(after.schemes.length,1);
  assert.equal((await client.query("select count(*)::int n from public.room_deletions")).rows[0].n,1);
  assert.deepEqual(errors,[]);
  console.log("PASS: ended-room rename, archive/unarchive, active-room restrictions, single-key 6 confirmation with stable focus, cancel, concurrent rename, lost response + reload recovery, other room/player/template preservation and mobile layout.");
}finally{if(browser)await browser.close();await chain;await engine.close();await vite.close();}
