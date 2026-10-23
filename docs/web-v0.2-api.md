# Web V0.2 server API

This version adds Netlify Functions and connects the React UI to them.
Supabase is the only business data source. Old V0.1 local data is not uploaded.

## Server configuration

Put these in ignored `.env.local` for local tests and in Netlify site
environment variables when deployment is approved:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Supabase **Transaction pooler** PostgreSQL URI (port 6543). Keep its password URL-encoded and private. |
| `APP_ORIGIN` | Exact website origin, for example `https://your-domain.example` (for local tests, `http://localhost:5173`). |
| `ACCESS_PASSWORD_HASH` | scrypt hash of the shared access password; generate locally with `pnpm auth:setup`. |
| `AUTH_SECRET` | At least 32 random bytes encoded as hex; `pnpm auth:setup` generates this too. |
| `DATABASE_CA_CERT` | Optional PEM root CA text if your Supabase pooler certificate needs a custom CA. |
| `DATABASE_CA_CERT_PATH` | Local alternative: path to the Supabase root certificate file, such as `supabase-ca.crt`. |

Never use a `VITE_` prefix for these variables. `DATABASE_URL` grants database
access and must never appear in browser JavaScript. `.env.local` is Git-ignored.
If a local TLS check reports `SELF_SIGNED_CERT_IN_CHAIN`, download the project
certificate from Supabase Dashboard → Database → Settings → SSL Configuration,
save it as `supabase-ca.crt` in the project root, and set
`DATABASE_CA_CERT_PATH=supabase-ca.crt` in `.env.local`. The certificate file is
Git-ignored. For Netlify, use `DATABASE_CA_CERT` with the PEM content instead of
a local path.
If the database password was reset and login reports `28P01`, run
`pnpm db:password` in the project folder and enter the new database password
twice. The terminal hides both entries and the script URL-encodes the password
in ignored `.env.local` without printing it.

## Authentication and request flow

1. `POST /api/auth/login` with JSON `{ "password": "..." }` and same-origin
   `Origin` header. The server uses scrypt, database-backed IP attempt counters,
   and a 7-day session stored by token hash. After five failures in 15 minutes,
   that IP is temporarily blocked.
2. The response sets a `__Host-scorekeeper_session` cookie with `HttpOnly`,
   `Secure`, and `SameSite=Strict`, and returns a CSRF token in JSON.
3. `GET /api/auth/session` rechecks the session and returns the CSRF token after
   page reload. All other business endpoints require the session cookie.
4. Every business write and `POST /api/auth/logout` needs the exact `Origin`
   plus the token in `X-CSRF-Token`. Logout revokes the session in PostgreSQL.

The browser should use relative, same-origin `/api/...` URLs and
`credentials: "same-origin"`. Do not store the password or session token in
local storage. The CSRF token belongs in application memory.

## Read endpoints

| Endpoint | Result |
| --- | --- |
| `GET /api/data` | Complete current `Database` shape, including global `revision`. |
| `GET /api/leaderboard?roomId=...&kind=points&month=YYYY-MM` | Room or global ranking, recomputed from effective rounds. `kind` can also be `winRate`, `emperorCount`, or `guardCount`. |
| `GET /api/history?roomId=...&playerId=...` | Historical rounds, including revoked and corrected records, plus player stats when `playerId` is supplied. |
| `GET /api/export` | V0.2: raw `Database`. Unreleased V0.3: versioned backup envelope containing `data` plus exact historical version references. |

## Writes

`POST /api/command` accepts:

```json
{
  "requestId": "a-new-random-uuid-for-this-user-action",
  "expectedRevision": 0,
  "action": "player.add",
  "payload": { "name": "Alice" }
}
```

Use `crypto.randomUUID()` once per user action and reuse that ID *only* for a
network retry of the identical request. Use `revision` from the last successful
read as `expectedRevision`. A changed request using the same ID returns 409;
an exact retry returns the original result with `replayed: true`. A stale
revision returns 409 with `STALE_VERSION`; reload `/api/data` before retrying
as a new action.

| Action | Payload |
| --- | --- |
| `player.add` | `name` |
| `player.rename` | `playerId`, `name` |
| `player.remove`, `player.restore` | `playerId` |
| `scheme.add` | `scheme` (complete scheme; version must be the next version) |
| `room.create` | `name`, five `playerIds`, `scheme: {id, version}`, `mode` |
| `room.replacePlayers` | `roomId`, five `playerIds` |
| `room.update` | `roomId`, `name`, `mode`, plus existing `scheme: {id, version}` or `newScheme` |
| `room.setStatus` | `roomId`, `status: "active" | "paused" | "ended"` |
| `round.save` | `roomId`, `input` with `emperorId`, `guardId`, five-player `order`, `adjustmentReason`; optional `finalScores` for manual correction. For a history edit also send `roundId` and `input.editReason`. |
| `round.revoke` | `roundId`, `reason` |

The server calculates outcome and automatic scores using the existing
TypeScript rules. Manual final scores require a reason. Writes lock the global
revision row and use one PostgreSQL transaction for all affected tables,
including history and the idempotency record. Historical corrections retain
the original player lineup, scheme, mode, rule version, and date.

## Validation

Unreleased V0.3 adds ended-room commands `room.rename` (`roomId`, `name`)
and `room.archive` (`roomId`, `archived` boolean). It also adds
`POST /api/rooms/delete/preview`, `POST /api/rooms/delete/commit`, and
`GET /api/rooms/delete/result?requestId=UUID`. These use the existing beta
session (no separate admin password). POST requires Origin and CSRF;
deletion requires an ended room, signed preview, exact typed room name,
current revision and idempotency ID. See [room management documentation](web-v0.3-room-management.md)
for transaction, audit redaction, backup format 2 and rollback details.

The unreleased V0.3 import API adds authenticated `POST /api/import/preview`,
`POST /api/import/prepare`, `POST /api/import/commit`, and
`GET /api/import/result?requestId=UUID`. POST requests require Origin and CSRF.
See [backup import documentation](web-v0.3-backup-import.md) for payloads,
format compatibility, limits, migration order, and recovery constraints.

`pnpm test` runs all unit tests plus migration and server/database integration tests.
`pnpm test:db` runs the rule/migration and API/auth integration subset. Both use
disposable local PGlite PostgreSQL databases, apply the actual migrations, and
never read `.env.local` or connect to production. PGlite tests do not replace
post-deployment checks of Supabase connectivity, TLS or Netlify sessions.

`pnpm test:browser` runs the React UI in Edge against an in-memory API mock.
It tests login, room and round flows, network retry, conflict handling, reload,
and logout without writing to Supabase.

`pnpm test:import` runs format, planning and PostgreSQL import tests.
`pnpm test:browser:import` runs the import UI against an isolated local
PostgreSQL adapter, including a lost response followed by page reload and
request recovery. Neither accesses production.

## Local frontend development

Keep the existing `DATABASE_URL` and optional certificate settings in ignored
`.env.local`. Run `pnpm auth:local` once and enter a shared test password twice
at the hidden prompts. This writes `APP_ORIGIN=http://localhost:5173`, a scrypt
password hash, and a random session signing secret to that ignored file. It
does not print the password or secret. Run `pnpm dev` to start both the local
API on `127.0.0.1:8787` and Vite on `localhost:5173`; Vite proxies `/api`.
Use `http://localhost:5173` in the browser so the origin check matches.

The frontend keeps the CSRF token only in memory, calls `/api/auth/session`
after reload, sends stable request IDs on writes, and reloads `/api/data`
after success. On an ambiguous network failure, “重试同一请求” reuses the request
ID. On 409 it blocks further edits until the user refreshes. Session cookies
are `HttpOnly`, `Secure`, and `SameSite=Strict`. Local development on localhost
supports Secure cookies in modern browsers.
