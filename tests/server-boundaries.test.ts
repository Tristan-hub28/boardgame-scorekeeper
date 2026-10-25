import { test } from "node:test";
import assert from "node:assert/strict";
import { routeApi, hasApiRoute } from "../server/router";
import netlifyApi from "../netlify/functions/api.mts";
import { databaseOptions, appOrigin, accessPasswordHash } from "../server/config";
import { setRepeatableRead, setDestructiveWriteLimits } from "../server/postgres/transaction";
import type { DbClient } from "../server/postgres/pool";

const origin = "https://scorekeeper.example.test";

test("通用路由和 Netlify 适配对已知与未知 API 返回相同状态、正文和响应头", async () => {
  const paths = ["/api/auth/login", "/api/auth/session", "/api/data", "/api/command",
    "/api/export", "/api/import/preview", "/api/import/result",
    "/api/rooms/delete/preview", "/api/rooms/delete/result", "/api/missing"];
  for (const path of paths) {
    assert.equal(hasApiRoute(path), path !== "/api/missing");
    const method = path.endsWith("/preview") || path === "/api/command" ? "POST" : "GET";
    const request = () => new Request(`${origin}${path}`, { method });
    const fromRouter = await routeApi(request(), { clientIp: "192.0.2.10" });
    const fromNetlify = await netlifyApi(request(), { ip: "192.0.2.10" });
    assert.equal(fromNetlify.status, fromRouter.status, path);
    assert.equal(await fromNetlify.text(), await fromRouter.text(), path);
    for (const name of ["content-type", "cache-control", "x-content-type-options"])
      assert.equal(fromNetlify.headers.get(name), fromRouter.headers.get(name), `${path} ${name}`);
  }
});

test("数据库连接只从集中配置读取，保留 URL 解码、TLS 校验及原有配置错误", () => {
  const previous = { url: process.env.DATABASE_URL, ca: process.env.DATABASE_CA_CERT,
    path: process.env.DATABASE_CA_CERT_PATH, origin: process.env.APP_ORIGIN,
    password: process.env.ACCESS_PASSWORD_HASH };
  try {
    delete process.env.DATABASE_URL;
    assert.throws(() => databaseOptions(), /DATABASE_URL is not configured/);
    process.env.DATABASE_URL = "not a url";
    assert.throws(() => databaseOptions(), /DATABASE_URL is invalid/);
    process.env.DATABASE_URL = "https://example.test/db";
    assert.throws(() => databaseOptions(), /DATABASE_URL must be a PostgreSQL URL/);
    process.env.DATABASE_URL = "postgresql://user%40local:pass%20word@db.example.test:5433/scorekeeper?sslmode=disable";
    delete process.env.DATABASE_CA_CERT_PATH;
    process.env.DATABASE_CA_CERT = "root\\nintermediate";
    const options = databaseOptions();
    assert.equal(options.host, "db.example.test");
    assert.equal(options.port, 5433);
    assert.equal(options.database, "scorekeeper");
    assert.equal(options.user, "user@local");
    assert.equal(options.password, "pass word");
    assert.equal(options.max, 1);
    assert.deepEqual(options.ssl, { rejectUnauthorized: true, servername: "db.example.test", ca: "root\nintermediate" });
    delete process.env.APP_ORIGIN;
    assert.throws(() => appOrigin(), /APP_ORIGIN is not configured/);
    process.env.APP_ORIGIN = origin;
    assert.equal(appOrigin(), origin);
    delete process.env.ACCESS_PASSWORD_HASH;
    assert.throws(() => accessPasswordHash(), /ACCESS_PASSWORD_HASH is not configured/);
  } finally {
    for (const [name, value] of Object.entries({ DATABASE_URL: previous.url, DATABASE_CA_CERT: previous.ca,
      DATABASE_CA_CERT_PATH: previous.path, APP_ORIGIN: previous.origin, ACCESS_PASSWORD_HASH: previous.password })) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("导入和删房事务继续按原顺序设置隔离级别及写入超时", async () => {
  const sql: string[] = [];
  const client = { query: async (statement: string) => { sql.push(statement); return { rows: [] }; } } as unknown as DbClient;
  await setRepeatableRead(client);
  await setDestructiveWriteLimits(client);
  assert.deepEqual(sql, [
    "set transaction isolation level repeatable read",
    "set local lock_timeout = '3s'",
    "set local statement_timeout = '15s'",
  ]);
});
