import { test } from "node:test";
import assert from "node:assert/strict";
import netlifyApi, { config } from "../netlify/functions/api.mts";

const origin = "https://scorekeeper.example.test";
const request = (path: string, init?: RequestInit) => new Request(`${origin}${path}`, init);

test("Netlify function serves all existing /api routes before the SPA fallback", async () => {
  assert.deepEqual(config.path, ["/api", "/api/*"]);
  assert.equal("region" in config, false);
  for (const path of [
    "/api/auth/session", "/api/data", "/api/leaderboard", "/api/history", "/api/export", "/api/import/result", "/api/rooms/delete/result",
  ]) {
    const response = await netlifyApi(request(path), { ip: "192.0.2.1" });
    assert.equal(response.status, 401, path);
    assert.equal((await response.json()).error, "UNAUTHORIZED", path);
  }
  for (const path of ["/api/command", "/api/auth/logout", "/api/import/preview", "/api/import/prepare", "/api/import/commit", "/api/rooms/delete/preview", "/api/rooms/delete/commit"]) {
    const response = await netlifyApi(request(path, { method: "POST" }), { ip: "192.0.2.1" });
    assert.equal(response.status, 401, path);
  }
  const missing = await netlifyApi(request("/api/missing"), { ip: "192.0.2.1" });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("content-type")?.startsWith("application/json"), true);
  assert.equal((await missing.json()).error, "NOT_FOUND");
});

test("Netlify login route rejects wrong method and cross-site requests before database access", async () => {
  process.env.APP_ORIGIN = origin;
  const get = await netlifyApi(request("/api/auth/login"), { ip: "192.0.2.1" });
  assert.equal(get.status, 405);
  const crossSite = await netlifyApi(request("/api/auth/login", {
    method: "POST",
    headers: { origin: "https://attacker.example.test", "content-type": "application/json" },
    body: JSON.stringify({ password: "wrong" }),
  }), { ip: "192.0.2.1" });
  assert.equal(crossSite.status, 403);
  assert.equal((await crossSite.json()).error, "INVALID_ORIGIN");
});
