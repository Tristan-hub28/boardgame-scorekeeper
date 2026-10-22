import { test } from "node:test";
import assert from "node:assert/strict";
import { CloudError, CloudStore } from "../src/data/storage";
import { emptyDatabase } from "../src/domain/store";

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
