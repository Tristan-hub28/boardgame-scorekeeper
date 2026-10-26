import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createPasswordHash, loginWithClient, requireSession, revokeSession, sessionCookie } from "../server/auth";
import { ApiError } from "../server/commands";
import { loadDatabase, saveChanges } from "../server/database";
import { localDatabase } from "./local-database";
import { executeCommand, type WriteCommandRequest } from "../server/http";
import { rankPlayers } from "../src/domain/rankings";
import { buildRankingSnapshot } from "../src/modules/rankings/statistics";
import type { Scheme } from "../src/domain/types";

// This test uses one PostgreSQL transaction and always rolls it back. It must
// never use a production site session, and it leaves no players or auth rows.
test("Supabase API business and auth integration, rolled back", async () => {
  const noGouji = { revision: 0, players: [], schemes: [], rooms: [], groups: [], rounds: [] };
  process.env.APP_ORIGIN = "http://localhost:5173";
  process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  process.env.ACCESS_PASSWORD_HASH = await createPasswordHash("integration-only password 1234");
  const { client, engine } = await localDatabase();
  let initialRevision = 0;
  let testPlayerId = "";
  try {
    await client.query("BEGIN");
    initialRevision = (await loadDatabase(client)).revision;
    let revision = initialRevision;
    const command = async (action: string, payload: Record<string, unknown>) => {
      const input: WriteCommandRequest = { requestId: randomUUID(), expectedRevision: revision,
        command: { action, payload } };
      const result = await executeCommand(client, input);
      revision = result.revision;
      return { input, result };
    };
    const flushConstraints = async () => {
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await client.query("SET CONSTRAINTS ALL DEFERRED");
    };
    const scheme: Scheme = {
      id: randomUUID(), version: 1, name: "API transaction test", gameType: "baohuang",
      createdAt: new Date().toISOString(),
      base: { royal: { emperor: 3, guard: 3, civilian: -2 },
        draw: { emperor: 0, guard: 0, civilian: 0 },
        civilian: { emperor: -3, guard: -3, civilian: 2 } },
      bonuses: [0, 0, 0, 0, 0], adjustments: { emperor: 0, guard: 0, civilian: 0 }, multiplier: 1,
    };
    await command("scheme.add", { scheme });
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) ids.push((await command("player.add", { name: `API test ${i}` })).result.entityId!);
    testPlayerId = ids[0];
    const roomId = (await command("room.create", { name: "API test room", playerIds: ids,
      scheme: { id: scheme.id, version: 1 }, mode: "standard" })).result.entityId!;
    await flushConstraints();
    const saved = await command("round.save", { roomId, input: { emperorId: ids[0],
      guardId: ids[1], order: ids, adjustmentReason: "" } });
    const roundId = saved.result.entityId!;
    await flushConstraints();
    const replay = await executeCommand(client, saved.input);
    assert.equal(replay.replayed, true);
    assert.equal(replay.revision, revision);
    await assert.rejects(() => executeCommand(client, { ...saved.input,
      command: { action: "player.add", payload: { name: "different" } } }),
    (error: unknown) => error instanceof ApiError && error.code === "REQUEST_ID_REUSED");
    await assert.rejects(() => executeCommand(client, { requestId: randomUUID(),
      expectedRevision: revision - 1, command: { action: "player.add", payload: { name: "stale" } } }),
    (error: unknown) => error instanceof ApiError && error.code === "STALE_VERSION");
    const corrected = [ids[1], ids[0], ...ids.slice(2)];
    await command("round.save", { roomId, roundId, input: { emperorId: ids[0], guardId: ids[1],
      order: corrected, adjustmentReason: "", editReason: "名次修正" } });
    await flushConstraints();
    const beforeRevoke = await loadDatabase(client);
    assert.deepEqual(beforeRevoke.rounds.find((r) => r.id === roundId)?.order, corrected);
    assert.equal(beforeRevoke.rounds.find((r) => r.id === roundId)?.revisions.length, 1);
    assert.equal(rankPlayers(beforeRevoke.rounds.filter((r) => r.roomId === roomId), "points").length, 5);
    assert.equal(buildRankingSnapshot(beforeRevoke, noGouji).players.length, 5);
    await command("round.revoke", { roundId, reason: "测试撤销" });
    await flushConstraints();
    const afterRevoke = await loadDatabase(client);
    assert.equal(afterRevoke.rounds.find((r) => r.id === roundId)?.revokeReason, "测试撤销");
    assert.equal(rankPlayers(afterRevoke.rounds.filter((r) => r.roomId === roomId), "points").length, 0);
    assert.equal(buildRankingSnapshot(afterRevoke, noGouji).players.length, 0);
    const replacementId = (await command("player.add", { name: "replacement" })).result.entityId!;
    const replacementIds = [...ids.slice(0, 4), replacementId];
    await command("room.replacePlayers", { roomId, playerIds: replacementIds });
    const newScheme = { ...scheme, version: 2, name: "API transaction test v2",
      base: { ...scheme.base, royal: { emperor: 4, guard: 4, civilian: -3 } } };
    await command("scheme.add", { scheme: newScheme });
    await command("room.update", { roomId, name: "Renamed room", mode: "combined",
      scheme: { id: scheme.id, version: 2 } });
    await flushConstraints();
    const secondRoundId = (await command("round.save", { roomId, input: {
      emperorId: replacementIds[0], guardId: replacementIds[1], order: replacementIds,
      adjustmentReason: "",
    } })).result.entityId!;
    await flushConstraints();
    await command("player.rename", { playerId: ids[0], name: "renamed player" });
    const withSecondRound = await loadDatabase(client);
    assert.equal(withSecondRound.rounds.find((r) => r.id === roundId)?.playerNames[ids[0]], "API test 1");
    assert.equal(withSecondRound.rounds.find((r) => r.id === roundId)?.scheme.version, 1);
    assert.equal(withSecondRound.rounds.find((r) => r.id === secondRoundId)?.scheme.version, 2);
    assert.equal(withSecondRound.rooms.find((r) => r.id === roomId)?.memberships.length, 2);
    assert.equal(withSecondRound.rooms.find((r) => r.id === roomId)?.configHistory.length, 2);
    await command("room.setStatus", { roomId, status: "ended" });
    await command("player.remove", { playerId: replacementId });
    assert.equal((await loadDatabase(client)).players.find((p) => p.id === replacementId)?.active, false);

    const request = (spoofedIp = "198.51.100.10") => new Request("http://localhost:5173/api/auth/login", {
      method: "POST", headers: { origin: "http://localhost:5173", "x-forwarded-for": spoofedIp },
    });
    assert.deepEqual(await loginWithClient(client, request(), "bad password", "192.0.2.11"),
      { ok: false, limited: false });
    const valid = await loginWithClient(client, request(), "integration-only password 1234", "192.0.2.11");
    assert.equal(valid.ok, true);
    if (!valid.ok) throw new Error("Login should have succeeded");
    const session = await requireSession(new Request("http://localhost:5173/api/data", {
      headers: { cookie: sessionCookie(valid.token).split(";")[0] },
    }), client);
    assert.equal(session.csrfToken, valid.csrfToken);
    await revokeSession(client, session);
    await assert.rejects(() => requireSession(new Request("http://localhost:5173/api/data", {
      headers: { cookie: sessionCookie(valid.token).split(";")[0] },
    }), client), (error: unknown) => error instanceof ApiError && error.status === 401);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const result = await loginWithClient(client, request(`198.51.100.${attempt}`), "bad password", "192.0.2.12");
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.limited, attempt === 5);
    }
    const blocked = await loginWithClient(client, request(), "integration-only password 1234", "192.0.2.12");
    assert.deepEqual(blocked, { ok: false, limited: true });

    // A later SQL failure must remove earlier writes in the same savepoint.
    const beforeFailure = await loadDatabase(client);
    const validId = randomUUID();
    const changed = structuredClone(beforeFailure);
    changed.players.push({ id: validId, name: "would roll back", active: true,
      createdAt: new Date().toISOString() });
    changed.players.push({ id: "not-a-uuid", name: "invalid", active: true,
      createdAt: new Date().toISOString() });
    await client.query("SAVEPOINT failure_case");
    await assert.rejects(() => saveChanges(client, beforeFailure, changed));
    await client.query("ROLLBACK TO SAVEPOINT failure_case");
    assert.equal((await client.query("select id from public.players where id=$1", [validId])).rowCount, 0);
  } finally {
    await client.query("ROLLBACK");
    const state = await client.query("select revision from public.scorekeeper_state where id=true");
    assert.equal(Number(state.rows[0].revision), initialRevision);
    if (testPlayerId) assert.equal((await client.query("select id from public.players where id=$1", [testPlayerId])).rowCount, 0);
    await engine.close();
  }
});
