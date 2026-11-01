import {
  handleCommand, handleData, handleExport, handleHistory, handleLeaderboard,
  handleLogin, handleLogout, handleSession, handleError,
} from "./http";
import { importHandler } from "./import-http";
import { roomDeleteHandler } from "./room-http";
import { handleGoujiData, handleGoujiImport } from "./gouji-http";
import { handleGuandanData } from "./guandan-http";
import { handleDoudizhuData } from "./doudizhu-http";
import { handleFullBackupExport } from "./full-backup";
import { fullRestoreHandler } from "./full-restore-http";

// The host supplies a trusted client IP. Never derive it from request headers.
export interface RequestContext { clientIp?: string; }

const handlers: Record<string, (request: Request) => Promise<Response>> = {
  "/api/auth/logout": handleLogout,
  "/api/auth/session": handleSession,
  "/api/data": handleData,
  "/api/gouji/data": handleGoujiData,
  "/api/guandan/data": handleGuandanData,
  "/api/doudizhu/data": handleDoudizhuData,
  "/api/gouji/import": handleGoujiImport,
  "/api/command": handleCommand,
  "/api/leaderboard": handleLeaderboard,
  "/api/history": handleHistory,
  "/api/export": handleExport,
  "/api/backup/full": handleFullBackupExport,
  "/api/backup/full/preview": fullRestoreHandler("preview"),
  "/api/backup/full/prepare": fullRestoreHandler("prepare"),
  "/api/backup/full/commit": fullRestoreHandler("commit"),
  "/api/backup/full/result": fullRestoreHandler("result"),
  "/api/import/preview": importHandler("preview"),
  "/api/import/prepare": importHandler("prepare"),
  "/api/import/commit": importHandler("commit"),
  "/api/import/result": importHandler("result"),
  "/api/rooms/delete/preview": roomDeleteHandler("preview"),
  "/api/rooms/delete/commit": roomDeleteHandler("commit"),
  "/api/rooms/delete/result": roomDeleteHandler("result"),
};

export const hasApiRoute = (path: string): boolean => path === "/api/auth/login" || Object.hasOwn(handlers, path);

export async function routeApi(request: Request, context: RequestContext = {}): Promise<Response> {
  try {
    const path = new URL(request.url).pathname;
    if (path === "/api/auth/login") return handleLogin(request, context.clientIp);
    const route = handlers[path];
    if (route) return route(request);
    return new Response(JSON.stringify({ error: "NOT_FOUND", message: "接口不存在" }), {
      status: 404,
      headers: { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) { return handleError(error); }
}
