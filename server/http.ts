import type { Session as SessionResponse, LogoutResponse, CommandResult, ErrorBody } from "../src/contracts/api";
import { createHash } from "node:crypto";
import { assertCsrf, assertOrigin, clearSessionCookie, login, requireSession, revokeSession, sessionCookie } from "./auth";
import { ApiError } from "./errors";
import { applyCommand } from "./commands";
import type { Command } from "../src/contracts/api";
import { loadDatabase, saveChanges, transaction, type DbClient } from "./database";
import { rankPlayers, type RankingKind } from "../src/domain/rankings";
import { statistics } from "../src/domain/store";
import { loadBackup } from "./backup";

const headers = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status = 200, extra?: Record<string, string>): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });
const allowed = (method: string, request: Request) => {
  if (request.method !== method) throw new ApiError(405, "请求方式无效", "METHOD_NOT_ALLOWED");
};
function failureCategory(error: unknown): string {
  if (!error || typeof error !== "object") return "unknown";
  const code = "code" in error ? error.code : undefined;
  if (typeof code === "string" && /^[A-Za-z0-9_]{2,48}$/.test(code)) return `code:${code}`;
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("DATABASE_URL ")) return "database_url_configuration";
  if (message.startsWith("APP_ORIGIN ")) return "app_origin_configuration";
  if (message.startsWith("ACCESS_PASSWORD_HASH ")) return "password_hash_configuration";
  if (message.startsWith("AUTH_SECRET ")) return "auth_secret_configuration";
  return "unknown";
}
async function body(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
    throw new ApiError(415, "需要 JSON 请求", "UNSUPPORTED_MEDIA_TYPE");
  const raw = await request.text();
  if (raw.length > 65_536) throw new ApiError(413, "请求数据过大", "PAYLOAD_TOO_LARGE");
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch { throw new ApiError(400, "JSON 格式无效"); }
}
export function handleError(error: unknown): Response {
  if (error instanceof ApiError) return json({ error: error.code, message: error.message } satisfies ErrorBody, error.status);
  if (error && typeof error === "object" && "code" in error) {
    if (error.code === "23505") return json({ error: "CONFLICT", message: "数据已发生变化，请刷新后重试" }, 409);
    if (error.code === "23503" || error.code === "23514" || error.code === "P0001")
      return json({ error: "INVALID_DATA", message: "数据未通过数据库约束验证" }, 400);
  }
  // Domain validation errors are user-facing; configuration and SQL errors are not.
  if (error instanceof Error && (/^(请|必须|只有|已|无效|昵称|本局|玩家|房间|对局|历史|手动|积分|皇帝|出牌|更换)/.test(error.message)))
    return json({ error: "INVALID_DATA", message: error.message }, 400);
  // Log only a fixed category or sanitized error code; messages can contain credentials.
  console.error("scorekeeper unexpected API error:", failureCategory(error));
  return json({ error: "SERVER_ERROR", message: "服务暂时不可用" }, 500);
}

export async function handleLogin(request: Request, clientIp?: string): Promise<Response> {
  try {
    allowed("POST", request);
    assertOrigin(request);
    const data = await body(request);
    if (typeof data.password !== "string" || data.password.length > 1024)
      throw new ApiError(400, "密码格式无效");
    const result = await login(request, data.password, clientIp);
    if (!result.ok) return json({ error: result.limited ? "RATE_LIMITED" : "WRONG_PASSWORD",
      message: result.limited ? "尝试过多，请 15 分钟后重试" : "访问密码错误" }, result.limited ? 429 : 401);
    return json({ authenticated: true, csrfToken: result.csrfToken, expiresAt: result.expiresAt } satisfies SessionResponse, 200,
      { "Set-Cookie": sessionCookie(result.token) });
  } catch (error) { return handleError(error); }
}

export async function handleSession(request: Request): Promise<Response> {
  try {
    allowed("GET", request);
    const session = await requireSession(request);
    return json({ authenticated: true, csrfToken: session.csrfToken, expiresAt: session.expiresAt } satisfies SessionResponse);
  } catch (error) { return handleError(error); }
}

export async function handleLogout(request: Request): Promise<Response> {
  try {
    allowed("POST", request);
    // Reject missing sessions before opening a database connection, then
    // recheck under the transaction before revoking the session.
    const existingSession = await requireSession(request);
    assertCsrf(request, existingSession);
    await transaction(async (client) => {
      const session = await requireSession(request, client);
      assertCsrf(request, session);
      await revokeSession(client, session);
    });
    return json({ authenticated: false } satisfies LogoutResponse, 200, { "Set-Cookie": clearSessionCookie() });
  } catch (error) { return handleError(error); }
}

export async function handleData(request: Request): Promise<Response> {
  try {
    allowed("GET", request);
    await requireSession(request);
    const db = await transaction(loadDatabase, true);
    return json(db);
  } catch (error) { return handleError(error); }
}

export async function handleCommand(request: Request): Promise<Response> {
  try {
    allowed("POST", request);
    const session = await requireSession(request);
    assertCsrf(request, session);
    const input = await body(request);
    if (typeof input.requestId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId))
      throw new ApiError(400, "请求 ID 无效");
    if (!Number.isSafeInteger(input.expectedRevision) || (input.expectedRevision as number) < 0)
      throw new ApiError(400, "数据版本无效");
    if (typeof input.action !== "string" || input.action.length > 80 ||
        !input.payload || typeof input.payload !== "object" || Array.isArray(input.payload))
      throw new ApiError(400, "业务操作格式无效");
    const requestId = input.requestId;
    const expectedRevision = input.expectedRevision as number;
    const command: Command = { action: input.action, payload: input.payload as Record<string, unknown> };
    const result = await transaction(async (client) => {
      // Recheck under a row lock so a concurrent logout cannot revoke the
      // session before this write commits.
      const currentSession = await requireSession(request, client);
      assertCsrf(request, currentSession);
      return executeCommand(client, { requestId, expectedRevision, command });
    });
    return json(result);
  } catch (error) { return handleError(error); }
}

export interface WriteCommandRequest { requestId: string; expectedRevision: number; command: Command; }
export async function executeCommand(client: DbClient, input: WriteCommandRequest): Promise<CommandResult> {
  const { requestId, expectedRevision, command } = input;
  const requestHash = createHash("sha256").update(JSON.stringify({ expectedRevision, ...command })).digest("hex");
  const state = await client.query("select revision from public.scorekeeper_state where id=true for update");
  const currentRevision = Number(state.rows[0].revision);
  const previous = await client.query("select request_hash, result_data from public.write_requests where request_id=$1", [requestId]);
  if (previous.rows.length) {
    if (previous.rows[0].request_hash !== requestHash)
      throw new ApiError(409, "请求 ID 已被用于另一项操作", "REQUEST_ID_REUSED");
    return { ...previous.rows[0].result_data, replayed: true };
  }
  if (expectedRevision !== currentRevision)
    throw new ApiError(409, "数据已在其他设备更新，请刷新最新数据后重试", "STALE_VERSION");
  const before = await loadDatabase(client);
  const after = structuredClone(before);
  const output = applyCommand(after, command);
  await saveChanges(client, before, after);
  const committedRevision = currentRevision + 1;
  await client.query("update public.scorekeeper_state set revision=$1, updated_at=now() where id=true", [committedRevision]);
  const response = { revision: committedRevision, ...output };
  await client.query(
    `insert into public.write_requests
     (request_id, request_hash, action, expected_revision, committed_revision, result_data)
     values($1,$2,$3,$4,$5,$6)`,
    [requestId, requestHash, command.action, expectedRevision, committedRevision, response],
  );
  return response;
}

export async function handleLeaderboard(request: Request): Promise<Response> {
  try {
    allowed("GET", request);
    await requireSession(request);
    const url = new URL(request.url);
    const roomId = url.searchParams.get("roomId");
    const kind = url.searchParams.get("kind") ?? "points";
    const month = url.searchParams.get("month") ?? undefined;
    if (!["points", "winRate", "emperorCount", "guardCount"].includes(kind) ||
        (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) throw new ApiError(400, "排行榜参数无效");
    const db = await transaction(loadDatabase, true);
    if (roomId && !db.rooms.some((r) => r.id === roomId)) throw new ApiError(404, "房间不存在");
    const rounds = roomId ? db.rounds.filter((r) => r.roomId === roomId) : db.rounds;
    return json({ revision: db.revision, entries: rankPlayers(rounds, kind as RankingKind, month) });
  } catch (error) { return handleError(error); }
}

export async function handleHistory(request: Request): Promise<Response> {
  try {
    allowed("GET", request);
    await requireSession(request);
    const url = new URL(request.url);
    const roomId = url.searchParams.get("roomId");
    const playerId = url.searchParams.get("playerId");
    const db = await transaction(loadDatabase, true);
    if (roomId && !db.rooms.some((r) => r.id === roomId)) throw new ApiError(404, "房间不存在");
    if (playerId && !db.players.some((p) => p.id === playerId)) throw new ApiError(404, "玩家不存在");
    const rounds = db.rounds.filter((r) => (!roomId || r.roomId === roomId) && (!playerId || r.playerIds.includes(playerId)));
    return json({ revision: db.revision, rounds,
      stats: playerId ? statistics(rounds, [playerId])[0] : undefined });
  } catch (error) { return handleError(error); }
}

export async function handleExport(request: Request): Promise<Response> {
  try {
    allowed("GET", request);
    await requireSession(request);
    const db = await transaction(loadBackup, true);
    return json(db, 200, { "Content-Disposition": `attachment; filename="boardgame-scorekeeper-${new Date().toISOString().slice(0, 10)}.json"` });
  } catch (error) { return handleError(error); }
}
