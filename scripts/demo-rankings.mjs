// Local read-only preview. All records are generated in memory; no cloud or production access.
import { randomUUID } from "node:crypto";
import { createServer } from "vite";
import { importFixture } from "../tests/import-fixture.ts";
import { addPlayer, saveRound } from "../src/domain/store.ts";
import { calculateRound, defaultScheme, settleGroup } from "../src/games/gouji/core/rules.ts";

const host = "127.0.0.1";
const port = Number(process.env.RANKINGS_PREVIEW_PORT || 5192);
const now = () => new Date().toISOString();
const db = importFixture().data;
["阿青", "小林", "小周", "小陈", "小赵"].forEach((name, index) => { db.players[index].name = name; });
for (const name of ["小吴", "小唐", "小何"]) addPlayer(db, name);
const ids = db.players.map(player => player.id);
const baoRoom = db.rooms[0];
baoRoom.name = "朋友保皇局";
saveRound(db, baoRoom.id, { emperorId: ids[0], guardId: ids[3],
  order: [ids[0], ids[3], ids[1], ids[2], ids[4]], adjustmentReason: "" });
saveRound(db, baoRoom.id, { emperorId: ids[1], guardId: ids[2],
  order: [ids[3], ids[4], ids[0], ids[1], ids[2]], adjustmentReason: "" });

const scheme = defaultScheme(randomUUID(), now());
const roomId = randomUUID();
const lineup = ids.slice(0, 6).map((playerId, index) => ({ playerId, federation: index < 3 ? "a" : "b" }));
const gouji = { revision: db.revision, players: db.players, schemes: [scheme], rooms: [{
  id: roomId, name: "朋友够级局", status: "active", createdAt: now(), scheme, regularCount: 1,
  lineups: [{ version: 1, groupNumber: 1, changedAt: now(), participants: lineup }],
}], groups: [], rounds: [] };
for (const [index, players] of [ids.slice(0, 6), [ids[0], ids[1], ids[2], ids[3], ids[6], ids[7]]].entries()) {
  const groupId = randomUUID();
  const participants = players.map((playerId, seat) => ({ playerId, federation: seat < 3 ? "a" : "b" }));
  const order = index === 0 ? players : [players[3], players[0], players[4], players[1], players[5], players[2]];
  const input = { participants, order, openings: {}, events: [] };
  const result = calculateRound(input, scheme);
  const round = { id: randomUUID(), groupId, kind: "regular", slot: 1, lineupVersion: 1,
    input, result, playerNames: Object.fromEntries(db.players.map(player => [player.id, player.name])),
    createdAt: now(), updatedAt: now(), rowVersion: 0, revisions: [] };
  gouji.rounds.push(round);
  gouji.groups.push({ id: groupId, roomId, number: index + 1, regularCount: 1, scheme,
    result: settleGroup([{ ...round, revoked: false }], 1, scheme.tieMode),
    createdAt: now(), updatedAt: now(), revisions: [] });
}

const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-rankings-preview-${process.pid}`,
  server: { host, port, strictPort: true },
  plugins: [{ name: "read-only-rankings-preview-api", configureServer(server) {
    server.middlewares.use("/api", (request, response) => {
      const path = new URL(request.url, `http://${host}:${port}`).pathname;
      const send = (body, status = 200) => {
        response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        response.end(JSON.stringify(body));
      };
      if (path === "/auth/session")
        return send({ authenticated: true, csrfToken: "preview-only", expiresAt: "2035-01-01T00:00:00.000Z" });
      if (path === "/data") return send(db);
      if (path === "/gouji/data") return send(gouji);
      return send({ error: "READ_ONLY_PREVIEW", message: "本地预览为只读模拟数据" }, 403);
    });
  } }],
});
await vite.listen();
console.log(`排行榜本地预览：http://${host}:${port}/`);
console.log("只读模拟数据；仅本机可访问，关闭进程即停止。");
