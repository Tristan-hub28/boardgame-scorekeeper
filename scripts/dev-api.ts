import { createServer } from "node:http";
import {
  handleCommand, handleData, handleExport, handleHistory, handleLeaderboard,
  handleLogin, handleLogout, handleSession,
} from "../server/http";
import { importHandler, IMPORT_REQUEST_LIMIT } from "../server/import-http";
import { roomDeleteHandler } from "../server/room-http";

const handlers: Record<string, (request: Request) => Promise<Response>> = {
  "/api/auth/login": handleLogin,
  "/api/auth/logout": handleLogout,
  "/api/auth/session": handleSession,
  "/api/data": handleData,
  "/api/command": handleCommand,
  "/api/leaderboard": handleLeaderboard,
  "/api/history": handleHistory,
  "/api/export": handleExport,
  "/api/import/preview": importHandler("preview"),
  "/api/import/prepare": importHandler("prepare"),
  "/api/import/commit": importHandler("commit"),
  "/api/import/result": importHandler("result"),
  "/api/rooms/delete/preview": roomDeleteHandler("preview"),
  "/api/rooms/delete/commit": roomDeleteHandler("commit"),
  "/api/rooms/delete/result": roomDeleteHandler("result"),
};

const server = createServer(async (incoming, outgoing) => {
  try {
    const origin = process.env.APP_ORIGIN;
    if (!origin) throw new Error("APP_ORIGIN is not configured");
    const url = new URL(incoming.url ?? "/", origin);
    const handler = handlers[url.pathname];
    if (!handler) { outgoing.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of incoming) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += data.length;
      if (size > (url.pathname.startsWith("/api/import/") ? IMPORT_REQUEST_LIMIT : 70_000)) { outgoing.writeHead(413).end(); return; }
      chunks.push(data);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
      else if (value !== undefined) headers.set(name, value);
    }
    const method = incoming.method ?? "GET";
    const request = new Request(url, { method, headers,
      ...(method !== "GET" && method !== "HEAD" ? { body: Buffer.concat(chunks) } : {}),
    });
    const response = await handler(request);
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, name) => { responseHeaders[name] = value; });
    outgoing.writeHead(response.status, responseHeaders);
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500, { "Content-Type": "application/json" });
    outgoing.end(JSON.stringify({ error: "SERVER_ERROR", message: "本地 API 暂时不可用" }));
  }
});
server.listen(8787, "127.0.0.1", () => process.stdout.write("Local API ready on 127.0.0.1:8787\n"));
