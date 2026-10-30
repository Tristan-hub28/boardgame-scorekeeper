// Local disposable preview. Uses PGlite migrations and never connects to the cloud database.
import { randomUUID } from "node:crypto";
import { createServer } from "vite";
import { localDatabase } from "../tests/local-database.ts";
import { loadDatabase } from "../server/postgres/scorekeeper.ts";
import { loadGoujiData } from "../server/gouji-service.ts";
import { loadGuandanData } from "../server/guandan-service.ts";
import { loadDoudizhuData } from "../server/doudizhu-service.ts";
import { executeCommand } from "../server/write-service.ts";

const port = 5174;
const { engine, client } = await localDatabase();
for (const name of ["测试玩家甲", "测试玩家乙", "测试玩家丙", "测试玩家丁"]) {
  await client.query("insert into public.players(id,name) values($1,$2)", [randomUUID(), name]);
}
function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk.toString();
    if (raw.length > 65536) throw new Error("请求过大");
  }
  return JSON.parse(raw);
}
const vite = await createServer({ configFile: false, cacheDir: `test-results/vite-doudizhu-preview-${process.pid}`,
  server: { host: "127.0.0.1", port, strictPort: true },
  plugins: [{ name: "isolated-doudizhu-preview-api", configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const path = new URL(req.url ?? "/", `http://127.0.0.1:${port}`).pathname;
      if (!path.startsWith("/api/")) return next();
      try {
        if (path === "/api/auth/session" && req.method === "GET")
          return send(res, 200, { authenticated: true, csrfToken: "doudizhu-preview", expiresAt: "2035-01-01T00:00:00.000Z" });
        if (path === "/api/data" && req.method === "GET") return send(res, 200, await loadDatabase(client));
        if (path === "/api/gouji/data" && req.method === "GET") return send(res, 200, await loadGoujiData(client));
        if (path === "/api/guandan/data" && req.method === "GET") return send(res, 200, await loadGuandanData(client));
        if (path === "/api/doudizhu/data" && req.method === "GET") return send(res, 200, await loadDoudizhuData(client));
        if (path === "/api/command" && req.method === "POST") {
          if (req.headers["x-csrf-token"] !== "doudizhu-preview") return send(res, 403, { error: "INVALID_CSRF", message: "测试请求无效" });
          const input = await readJson(req);
          await client.query("begin");
          try {
            const output = await executeCommand(client, { requestId: input.requestId,
              expectedRevision: input.expectedRevision, command: { action: input.action, payload: input.payload },
              actorId: "local-preview" });
            await client.query("commit");
            return send(res, 200, output);
          } catch (error) { await client.query("rollback"); throw error; }
        }
        return send(res, 404, { error: "NOT_FOUND", message: "测试接口不存在" });
      } catch (error) {
        const status = typeof error.status === "number" ? error.status : 400;
        return send(res, status, { error: error.code ?? "INVALID_DATA", message: error.message ?? "测试请求失败" });
      }
    });
  } }],
});
await vite.listen();
process.stdout.write(`Dou Dizhu preview ready: http://127.0.0.1:${port}/\n`);
async function stop() { await vite.close(); await engine.close(); }
process.on("SIGINT", () => void stop().then(() => process.exit(0)));
process.on("SIGTERM", () => void stop().then(() => process.exit(0)));
