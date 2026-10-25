import { test } from "node:test";
import assert from "node:assert/strict";
import { CloudError, CloudStore } from "../src/data/storage";
import { emptyDatabase } from "../src/domain/store";
import { importFixture } from "./import-fixture";
import type { ApplicationApi, DataManagementApi, RoomManagementApi } from "../src/contracts/client";

const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("云端读取和写入使用同源 Cookie、CSRF、版本号和请求 ID", async () => {
  const seen: { path: string; init?: RequestInit }[] = [];
  const store = new CloudStore((async (path: string, init?: RequestInit) => {
    seen.push({ path, init });
    if (path === "/api/auth/session") return response({ authenticated: true, csrfToken: "csrf", expiresAt: "2030-01-01" });
    if (path === "/api/data") return response(emptyDatabase());
    if (path === "/api/command") return response({ revision: 1, entityId: "created" });
    throw new Error("unexpected path");
  }) as typeof fetch);
  await store.session();
  assert.equal((await store.load()).revision, 0);
  const result = await store.command("player.add", { name: "阿青" }, 0, "request-id");
  assert.equal(result.entityId, "created");
  assert.deepEqual(seen.map((item) => item.path), ["/api/auth/session", "/api/data", "/api/command"]);
  assert.ok(seen.every((item) => item.init?.credentials === "same-origin" && item.init?.cache === "no-store"));
  assert.equal((seen[2].init?.headers as Record<string, string>)["X-CSRF-Token"], "csrf");
  assert.deepEqual(JSON.parse(String(seen[2].init?.body)), {
    requestId: "request-id", expectedRevision: 0, action: "player.add", payload: { name: "阿青" },
  });
});

test("错误密码、会话过期和冲突不会变成成功", async () => {
  let calls = 0;
  const store = new CloudStore((async (path: string) => {
    calls++;
    if (path === "/api/auth/login") return response({ error: "WRONG_PASSWORD", message: "访问密码错误" }, 401);
    return response({ error: "STALE_VERSION", message: "请刷新" }, 409);
  }) as typeof fetch);
  await assert.rejects(() => store.login("wrong"),
    (error: unknown) => error instanceof CloudError && error.status === 401 && error.code === "WRONG_PASSWORD");
  await assert.rejects(() => store.command("player.add", { name: "x" }, 0, "id"),
    (error: unknown) => error instanceof CloudError && error.status === 401);
  assert.equal(calls, 1, "missing CSRF blocks the request before fetch");

  const conflicting = new CloudStore((async (path: string) => path === "/api/auth/session"
    ? response({ authenticated: true, csrfToken: "csrf", expiresAt: "2030-01-01" })
    : response({ error: "STALE_VERSION", message: "请刷新" }, 409)) as typeof fetch);
  await conflicting.session();
  await assert.rejects(() => conflicting.command("player.add", { name: "x" }, 0, "id"),
    (error: unknown) => error instanceof CloudError && error.status === 409 && error.code === "STALE_VERSION");
});

test("网络中断、无效云端快照和导出失败均明确报错", async () => {
  const offline = new CloudStore((async () => { throw new Error("offline"); }) as typeof fetch);
  await assert.rejects(() => offline.session(),
    (error: unknown) => error instanceof CloudError && error.code === "NETWORK_ERROR");
  const damaged = new CloudStore((async () => response({ revision: 0 })) as typeof fetch);
  await assert.rejects(() => damaged.load(),
    (error: unknown) => error instanceof CloudError && error.code === "BAD_DATA");
  await assert.rejects(() => damaged.exportData(),
    (error: unknown) => error instanceof CloudError && error.code === "BAD_DATA");
});

test("导入及删房能力接口保留路径、请求正文、CSRF 和结果查询编码", async () => {
  const seen: { path: string; init?: RequestInit }[] = [];
  const store: ApplicationApi = new CloudStore((async (path: string, init?: RequestInit) => {
    seen.push({ path, init });
    if (path === "/api/auth/login") return response({ authenticated: true, csrfToken: "csrf", expiresAt: "2030-01-01" });
    return response({ report: null });
  }) as typeof fetch);
  const data: DataManagementApi = store, rooms: RoomManagementApi = store;
  await store.login("password");
  const backup = { format: "unchanged-wire-input" }, choices = { "player:1": "keep" as const };
  const importInput = { backup, choices, expectedRevision: 9, requestId: "import-id", token: "signed-import" };
  const deleteInput = { roomId: "room-id", confirmedName: "房间", confirmationCode: "6", expectedRevision: 9, requestId: "delete-id", token: "signed-delete" };
  await data.previewImport(backup, choices, 9);
  await data.prepareImport(backup, choices, 9);
  await data.commitImport(importInput);
  assert.deepEqual(await data.importResult("id/?&中"), { report: null });
  await rooms.previewRoomDelete("room-id");
  await rooms.deleteRoom(deleteInput);
  assert.deepEqual(await rooms.roomDeleteResult("id/?&中"), { report: null });
  await store.logout();
  assert.deepEqual(seen.map(({ path }) => path), [
    "/api/auth/login", "/api/import/preview", "/api/import/prepare", "/api/import/commit",
    "/api/import/result?requestId=id%2F%3F%26%E4%B8%AD", "/api/rooms/delete/preview",
    "/api/rooms/delete/commit", "/api/rooms/delete/result?requestId=id%2F%3F%26%E4%B8%AD", "/api/auth/logout",
  ]);
  const expectedBodies = new Map([
    [0, '{"password":"password"}'],
    [1, JSON.stringify({ backup, choices, expectedRevision: 9 })],
    [2, JSON.stringify({ backup, choices, expectedRevision: 9 })],
    [3, JSON.stringify(importInput)], [5, '{"roomId":"room-id"}'],
    [6, JSON.stringify(deleteInput)], [8, "{}"],
  ]);
  for (const [i, request] of seen.entries()) {
    assert.equal(request.init?.credentials, "same-origin");
    assert.equal(request.init?.cache, "no-store");
    assert.equal(request.init?.body, expectedBodies.get(i));
    assert.equal(request.init?.method, expectedBodies.has(i) ? "POST" : undefined);
    if (expectedBodies.has(i)) assert.deepEqual(request.init?.headers, i === 0
      ? { "Content-Type": "application/json" }
      : { "Content-Type": "application/json", "X-CSRF-Token": "csrf" });
  }
  await assert.rejects(() => rooms.deleteRoom(deleteInput), (e: unknown) => e instanceof CloudError && e.status === 401);
  assert.equal(seen.length, 9, "logout clears CSRF before subsequent writes");
});

test("导出返回原始 JSON；校验补齐的旧字段不会写回导出内容", async () => {
  const original = importFixture();
  Reflect.deleteProperty(original.data.rounds[0], "ruleVersion");
  const serialized = JSON.stringify(original);
  const store = new CloudStore((async () => response(original)) as typeof fetch);
  assert.equal(await store.exportData(), serialized);
  assert.equal(JSON.stringify(original), serialized);
});

test("JSON 错误、401 清除凭据、错误正文缺失和网络错误保持原有分类", async () => {
  let next = response({ authenticated: true, csrfToken: "csrf", expiresAt: "2030-01-01" });
  let calls = 0;
  const store = new CloudStore((async () => { calls++; return next; }) as typeof fetch);
  await store.session();
  next = new Response("not JSON", { status: 502 });
  await assert.rejects(() => store.load(), (e: unknown) => e instanceof CloudError && e.status === 502 && e.code === "BAD_RESPONSE");
  next = response({}, 503);
  await assert.rejects(() => store.load(), (e: unknown) => e instanceof CloudError && e.status === 503 && e.code === "SERVER_ERROR");
  next = response({ error: "UNAUTHORIZED", message: "过期" }, 401);
  await assert.rejects(() => store.load(), (e: unknown) => e instanceof CloudError && e.status === 401 && e.message === "过期");
  const before = calls;
  await assert.rejects(() => store.command("player.add", { name: "x" }, 0, "id"), (e: unknown) => e instanceof CloudError && e.status === 401);
  assert.equal(calls, before);
});
