import {
  handleCommand, handleData, handleExport, handleHistory, handleLeaderboard,
  handleLogin, handleLogout, handleSession, handleError,
} from "../../server/http";
import { importHandler } from "../../server/import-http";
import { roomDeleteHandler } from "../../server/room-http";

// Netlify supplies this field from its request context, not from client headers.
interface NetlifyContext { ip?: string; }

export const config = { path: ["/api", "/api/*"] };

const handlers: Record<string, (request: Request) => Promise<Response>> = {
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

export default async function handler(request: Request, context: NetlifyContext): Promise<Response> {
  try {
    const path = new URL(request.url).pathname;
    if (path === "/api/auth/login") return handleLogin(request, context.ip);
    const route = handlers[path];
    if (route) return route(request);
    return new Response(JSON.stringify({ error: "NOT_FOUND", message: "接口不存在" }), {
      status: 404,
      headers: { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) { return handleError(error); }
}
