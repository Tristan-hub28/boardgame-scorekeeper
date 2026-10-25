// Local, in-memory Gouji preview. No database, cloud API or production credentials.
import { randomUUID } from "node:crypto";
import { createServer } from "vite";
import { emptyDatabase } from "../src/domain/store.ts";
import { calculateRound, defaultScheme, settleGroup } from "../src/games/gouji/core/rules.ts";

const host = "127.0.0.1";
const port = 5178;
const now = () => new Date().toISOString();
const players = Array.from({ length: 8 }, (_, index) => ({
  id: randomUUID(), name: `演示玩家${index + 1}`, active: true, createdAt: now(),
}));
const participants = players.slice(0, 6).map((player, index) => ({
  playerId: player.id, federation: index < 3 ? "a" : "b",
}));
const scheme = defaultScheme("00000000-0000-4000-8000-000000000150", "2026-10-25T00:00:00.000Z");
const state = {
  revision: 0, players, schemes: [scheme],
  rooms: [{ id: randomUUID(), name: "够级本地演示房间", status: "active", createdAt: now(),
    scheme, regularCount: 1,
    lineups: [{ version: 1, groupNumber: 1, changedAt: now(), participants }] }],
  groups: [], rounds: [],
};
const room = state.rooms[0];
state.groups.push({ id: randomUUID(), roomId: room.id, number: 1, regularCount: 1, scheme,
  result: settleGroup([], 1, scheme.tieMode), createdAt: now(), updatedAt: now(), revisions: [] });
const responses = new Map();

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}
function requireRow(list, id, label) {
  const row = list.find(item => item.id === id);
  if (!row) fail(`${label}不存在`, 404);
  return row;
}
function syncGroup(group) {
  group.result = settleGroup(state.rounds.filter(round => round.groupId === group.id).map(round => ({
    id: round.id, kind: round.kind, slot: round.slot, revoked: !!round.revokedAt,
    excluded: !!round.excludedAt, input: round.input, result: round.result,
  })), group.regularCount, group.scheme.tieMode);
  group.updatedAt = now();
}
function applyCommand(action, payload) {
  const p = payload ?? {};
  if (action === "player.add") {
    const id = randomUUID();
    state.players.push({ id, name: String(p.name).trim(), active: true, createdAt: now() });
    return { entityId: id };
  }
  if (action === "gouji.scheme.add") {
    const previous = state.schemes.filter(item => item.id === p.scheme.id);
    const next = { ...p.scheme, version: previous.length + 1, createdAt: now() };
    state.schemes.push(next);
    return { entityId: next.id };
  }
  if (action === "gouji.room.create") {
    const selected = state.schemes.find(item => item.id === p.scheme.id && item.version === p.scheme.version);
    if (!selected) fail("积分方案不存在");
    const id = randomUUID();
    state.rooms.push({ id, name: String(p.name).trim(), status: "active", createdAt: now(),
      scheme: selected, regularCount: p.regularCount,
      lineups: [{ version: 1, groupNumber: 1, changedAt: now(), participants: p.participants }] });
    return { entityId: id };
  }
  if (action === "gouji.room.lineup") {
    const target = requireRow(state.rooms, p.roomId, "房间");
    const last = state.groups.filter(group => group.roomId === target.id && !group.deletedAt).at(-1);
    target.lineups.push({ version: target.lineups.at(-1).version + 1,
      groupNumber: last?.result.status === "in-progress" ? last.number : (last?.number ?? 0) + 1,
      changedAt: now(), participants: p.participants });
    return { entityId: target.id };
  }
  if (action === "gouji.room.config") {
    const target = requireRow(state.rooms, p.roomId, "房间");
    const selected = state.schemes.find(item => item.id === p.scheme.id && item.version === p.scheme.version);
    if (!selected) fail("积分方案不存在");
    Object.assign(target, { name: String(p.name).trim(), regularCount: p.regularCount, scheme: selected });
    return { entityId: target.id };
  }
  if (action === "gouji.room.status") {
    const target = requireRow(state.rooms, p.roomId, "房间");
    target.status = p.status;
    if (p.status === "ended") target.endedAt = now();
    return { entityId: target.id };
  }
  if (action === "gouji.group.create") {
    const target = requireRow(state.rooms, p.roomId, "房间");
    const number = Math.max(0, ...state.groups.filter(group => group.roomId === target.id).map(group => group.number)) + 1;
    const id = randomUUID();
    state.groups.push({ id, roomId: target.id, number, regularCount: target.regularCount, scheme: target.scheme,
      result: settleGroup([], target.regularCount, target.scheme.tieMode),
      createdAt: now(), updatedAt: now(), revisions: [] });
    return { entityId: id };
  }
  if (action === "gouji.group.config") {
    const group = requireRow(state.groups, p.groupId, "分组");
    group.revisions.push({ at: now(), reason: p.reason, previousRegularCount: group.regularCount });
    group.regularCount = p.regularCount;
    syncGroup(group);
    return { entityId: group.id };
  }
  if (action === "gouji.round.save") {
    const group = requireRow(state.groups, p.groupId, "分组");
    const result = calculateRound(p.input, group.scheme);
    const previous = p.roundId ? requireRow(state.rounds, p.roundId, "对局") : undefined;
    const id = previous?.id ?? randomUUID();
    if (previous) {
      previous.revisions.push({ at: now(), reason: p.editReason, previous: {
        input: previous.input, result: previous.result, playerNames: previous.playerNames,
      } });
      Object.assign(previous, { input: p.input, result, updatedAt: now(), rowVersion: previous.rowVersion + 1 });
    } else state.rounds.push({ id, groupId: group.id, kind: p.kind, slot: p.slot,
      lineupVersion: state.rooms.find(item => item.id === group.roomId).lineups.at(-1).version,
      input: p.input, result, playerNames: Object.fromEntries(state.players.map(player => [player.id, player.name])),
      createdAt: now(), updatedAt: now(), rowVersion: 0, revisions: [] });
    if (p.extraPolicy) for (const extra of state.rounds.filter(round => round.groupId === group.id &&
      round.kind === "extra" && !round.revokedAt && !round.excludedAt)) {
      if (p.extraPolicy === "keep") Object.assign(extra, { excludedAt: now(), excludeReason: "演示：仅保留历史" });
      else Object.assign(extra, { revokedAt: now(), revokeReason: "演示：撤销旧加赛" });
      extra.rowVersion++;
    }
    syncGroup(group);
    return { entityId: id };
  }
  if (action === "gouji.round.revoke") {
    const round = requireRow(state.rounds, p.roundId, "对局");
    Object.assign(round, { revokedAt: now(), revokeReason: p.reason, rowVersion: round.rowVersion + 1 });
    syncGroup(requireRow(state.groups, round.groupId, "分组"));
    return { entityId: round.id };
  }
  if (action === "gouji.group.delete") {
    const group = requireRow(state.groups, p.groupId, "分组");
    Object.assign(group, { deletedAt: now(), deleteReason: p.reason });
    return { entityId: group.id };
  }
  fail(`演示站暂不支持操作：${action}`);
}

const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-gouji-demo-${process.pid}`,
  server: { host, port, strictPort: true },
  plugins: [{ name: "local-gouji-demo-api", configureServer(server) {
    server.middlewares.use("/api", async (request, response) => {
      const path = new URL(request.url, `http://${host}:${port}`).pathname;
      const send = (body, status = 200) => {
        response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        response.end(JSON.stringify(body));
      };
      try {
        if (path === "/auth/session" || path === "/auth/login")
          return send({ authenticated: true, csrfToken: "local-demo", expiresAt: "2035-01-01T00:00:00.000Z" });
        if (path === "/auth/logout") return send({});
        if (path === "/data") return send({ ...emptyDatabase(), revision: state.revision, players: state.players });
        if (path === "/gouji/data") return send(state);
        if (path === "/command" && request.method === "POST") {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const command = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const cached = responses.get(command.requestId);
          if (cached) return send(cached);
          if (command.expectedRevision !== state.revision)
            return send({ error: "STALE_VERSION", message: "演示数据已变化，请刷新" }, 409);
          const output = applyCommand(command.action, command.payload);
          state.revision++;
          const result = { revision: state.revision, ...output };
          responses.set(command.requestId, result);
          return send(result);
        }
        return send({ error: "NOT_FOUND", message: "本地演示仅支持够级操作" }, 404);
      } catch (error) {
        return send({ error: "DEMO_ERROR", message: error.message }, error.status ?? 400);
      }
    });
  } }],
});
await vite.listen();
console.log(`够级本地演示已启动：http://${host}:${port}/`);
console.log("仅监听本机；所有数据都在内存中，停止进程后清空。按 Ctrl+C 结束。");
