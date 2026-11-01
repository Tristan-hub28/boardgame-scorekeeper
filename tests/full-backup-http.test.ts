import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { localDatabase } from "./local-database";
import { requireSession } from "../server/auth";

test("full backup can recheck an authenticated session in a read-only transaction", async () => {
  const { engine, client } = await localDatabase();
  const previous = process.env.AUTH_SECRET;
  try {
    process.env.AUTH_SECRET = "a".repeat(64);
    const token = randomBytes(32).toString("base64url");
    const csrf = createHmac("sha256", Buffer.from(process.env.AUTH_SECRET, "hex"))
      .update(`csrf:${token}`).digest("hex");
    const digest = (s: string) => createHash("sha256").update(s).digest("hex");
    await client.query("insert into public.access_sessions(token_hash,csrf_hash,expires_at) values($1,$2,$3)",
      [digest(token), digest(csrf), new Date(Date.now() + 3600000).toISOString()]);
    const request = new Request("https://example.test/api/backup/full", {
      headers: { cookie: `__Host-scorekeeper_session=${token}` },
    });
    await client.query("begin isolation level repeatable read read only");
    assert.equal((await requireSession(request, client, false)).token, token);
    await client.query("commit");
    await client.query("begin isolation level repeatable read read only");
    await assert.rejects(() => requireSession(request, client), /read-only transaction/i);
    await client.query("rollback");
  } finally {
    if (previous === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = previous;
    await engine.close();
  }
});
