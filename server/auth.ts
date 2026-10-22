import { createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { ApiError } from "./commands";
import { transaction, type DbClient } from "./database";

const derive = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) =>
  scryptCallback(password, salt, 64, SCRYPT_OPTIONS, (error, key) =>
    error ? reject(error) : resolve(key as Buffer)));
const COOKIE_NAME = "__Host-scorekeeper_session";
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1 };

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = (): Buffer => {
  const raw = process.env.AUTH_SECRET;
  if (!raw || raw.length % 2 !== 0 || !/^[0-9a-f]{64,}$/i.test(raw))
    throw new Error("AUTH_SECRET must be at least 32 random bytes in hex");
  return Buffer.from(raw, "hex");
};
const mac = (value: string) => createHmac("sha256", secret()).update(value).digest("hex");
const csrfFor = (token: string) => mac(`csrf:${token}`);

export async function createPasswordHash(password: string, salt = randomBytes(16)): Promise<string> {
  if (password.length < 12) throw new ApiError(400, "内测密码至少需要 12 个字符");
  const derived = await derive(password, salt);
  return `scrypt:16384:8:1:${salt.toString("hex")}:${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt" || parts[1] !== "16384" ||
      parts[2] !== "8" || parts[3] !== "1" || !/^[0-9a-f]{32}$/i.test(parts[4]) ||
      !/^[0-9a-f]{128}$/i.test(parts[5])) throw new Error("ACCESS_PASSWORD_HASH is invalid");
  const actual = await derive(password, Buffer.from(parts[4], "hex"));
  return timingSafeEqual(actual, Buffer.from(parts[5], "hex"));
}

export function assertOrigin(request: Request): void {
  const expected = process.env.APP_ORIGIN;
  if (!expected) throw new Error("APP_ORIGIN is not configured");
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(expected).origin ||
      request.headers.get("sec-fetch-site") === "cross-site")
    throw new ApiError(403, "请求来源无效", "INVALID_ORIGIN");
}

function cookieToken(request: Request): string | undefined {
  const raw = request.headers.get("cookie") ?? "";
  const entry = raw.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`));
  const value = entry?.slice(COOKIE_NAME.length + 1);
  return value && /^[a-zA-Z0-9_-]{43}$/.test(value) ? value : undefined;
}

export function sessionCookie(token: string): string {
  return `${COOKIE_NAME}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
}
export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export interface Session { token: string; csrfToken: string; expiresAt: string; }
export async function requireSession(request: Request, client?: DbClient): Promise<Session> {
  const token = cookieToken(request);
  if (!token) throw new ApiError(401, "请先输入内测访问密码", "UNAUTHORIZED");
  const lookup = (db: DbClient) => db.query(
    `select expires_at, csrf_hash from public.access_sessions
     where token_hash=$1 and revoked_at is null and expires_at > now()${client ? " for share" : ""}`,
    [sha256(token)],
  );
  const result = client ? await lookup(client) : await transaction(lookup, true);
  if (result.rows.length !== 1) throw new ApiError(401, "登录已过期，请重新验证", "UNAUTHORIZED");
  const csrfToken = csrfFor(token);
  if (!timingSafeEqual(Buffer.from(sha256(csrfToken)), Buffer.from(result.rows[0].csrf_hash)))
    throw new ApiError(401, "登录已失效", "UNAUTHORIZED");
  return { token, csrfToken, expiresAt: new Date(result.rows[0].expires_at).toISOString() };
}

export function assertCsrf(request: Request, session: Session): void {
  assertOrigin(request);
  const supplied = request.headers.get("x-csrf-token") ?? "";
  if (!/^[0-9a-f]{64}$/i.test(supplied) ||
      !timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(session.csrfToken, "hex")))
    throw new ApiError(403, "CSRF 验证失败，请刷新页面", "INVALID_CSRF");
}

export async function login(request: Request, password: string, clientIp = "local"): Promise<
  { ok: true; token: string; csrfToken: string; expiresAt: string } | { ok: false; limited: boolean }
> {
  return transaction((client) => loginWithClient(client, request, password, clientIp));
}

export async function loginWithClient(client: DbClient, request: Request, password: string, clientIp = "local"): Promise<
  { ok: true; token: string; csrfToken: string; expiresAt: string } | { ok: false; limited: boolean }
> {
  assertOrigin(request);
  const encoded = process.env.ACCESS_PASSWORD_HASH;
  if (!encoded) throw new Error("ACCESS_PASSWORD_HASH is not configured");
  // The hosting adapter supplies the trusted client IP. Never trust a request
  // header here: callers can forge X-Forwarded-For and bypass rate limiting.
  const clientKey = mac(`login-ip:${clientIp.trim() || "unknown"}`);
  await client.query("insert into public.login_attempts(client_key) values($1) on conflict do nothing", [clientKey]);
  const row = (await client.query("select * from public.login_attempts where client_key=$1 for update", [clientKey])).rows[0];
  const now = Date.now();
  if (row.blocked_until && new Date(row.blocked_until).getTime() > now) return { ok: false, limited: true };
  const windowStart = new Date(row.window_start).getTime();
  const failed = now - windowStart > WINDOW_MS ? 0 : row.failed_count as number;
  const valid = await verifyPassword(password, encoded);
  if (!valid) {
    const count = failed + 1;
    await client.query(
      `update public.login_attempts set window_start=$2, failed_count=$3,
       blocked_until=$4, last_attempt_at=now() where client_key=$1`,
      [clientKey, failed === 0 ? new Date(now) : row.window_start, count,
        count >= MAX_FAILURES ? new Date(now + WINDOW_MS) : null],
    );
    return { ok: false, limited: count >= MAX_FAILURES };
  }
  await client.query(
    "update public.login_attempts set window_start=now(), failed_count=0, blocked_until=null, last_attempt_at=now() where client_key=$1",
    [clientKey],
  );
  const token = randomBytes(32).toString("base64url");
  const csrfToken = csrfFor(token);
  const expiresAt = new Date(now + SESSION_SECONDS * 1000).toISOString();
  await client.query(
    "insert into public.access_sessions(token_hash, csrf_hash, expires_at) values($1,$2,$3)",
    [sha256(token), sha256(csrfToken), expiresAt],
  );
  return { ok: true, token, csrfToken, expiresAt };
}

export async function logout(session: Session): Promise<void> {
  await transaction((client) => revokeSession(client, session));
}

export async function revokeSession(client: DbClient, session: Session): Promise<void> {
  await client.query("update public.access_sessions set revoked_at=now() where token_hash=$1 and revoked_at is null", [sha256(session.token)]);
}
