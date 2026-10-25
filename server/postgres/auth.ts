import type { DbClient } from "./pool";

export function lookupSession(client: DbClient, tokenHash: string, forShare: boolean) {
  return client.query(
    `select expires_at, csrf_hash from public.access_sessions
     where token_hash=$1 and revoked_at is null and expires_at > now()${forShare ? " for share" : ""}`,
    [tokenHash],
  );
}

export async function lockLoginAttempt(client: DbClient, clientKey: string) {
  await client.query("insert into public.login_attempts(client_key) values($1) on conflict do nothing", [clientKey]);
  return (await client.query("select * from public.login_attempts where client_key=$1 for update", [clientKey])).rows[0];
}

export function recordFailedLogin(client: DbClient, clientKey: string, windowStart: Date, count: number, blockedUntil: Date | null) {
  return client.query(
    `update public.login_attempts set window_start=$2, failed_count=$3,
       blocked_until=$4, last_attempt_at=now() where client_key=$1`,
    [clientKey, windowStart, count, blockedUntil],
  );
}

export function recordSuccessfulLogin(client: DbClient, clientKey: string) {
  return client.query(
    "update public.login_attempts set window_start=now(), failed_count=0, blocked_until=null, last_attempt_at=now() where client_key=$1",
    [clientKey],
  );
}

export function createSessionRecord(client: DbClient, tokenHash: string, csrfHash: string, expiresAt: string) {
  return client.query(
    "insert into public.access_sessions(token_hash, csrf_hash, expires_at) values($1,$2,$3)",
    [tokenHash, csrfHash, expiresAt],
  );
}

export function revokeSessionRecord(client: DbClient, tokenHash: string) {
  return client.query("update public.access_sessions set revoked_at=now() where token_hash=$1 and revoked_at is null", [tokenHash]);
}
