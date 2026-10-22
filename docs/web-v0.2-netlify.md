# Web V0.2 Netlify deployment checklist

Import the private GitHub repository `Tristan-hub28/boardgame-scorekeeper` with
the production branch `main`. Use the repository root as the base directory.
`netlify.toml` sets the build command to `pnpm build`, the publish directory to
`dist`, the Functions directory to `netlify/functions`, and the SPA fallback.
The `api.mts` Netlify Function serves `/api/*` before the SPA fallback. The
CommonJS `pg` driver is packaged as an external Node module so the ESM function
can load it. Netlify should detect `pnpm-lock.yaml` and install dependencies
with pnpm.

Set these **site environment variables** in Netlify before the first deploy,
using the **production** deploy context. On plans that offer variable scopes,
choose **Functions**; otherwise the default **All scopes** works. Do not put
their values in `netlify.toml`, Git, build arguments, or any `VITE_` variable.

| Name | Value to supply privately |
| --- | --- |
| `DATABASE_URL` | The existing Seoul Supabase **Transaction pooler** URI (port 6543), with the current password URL-encoded. |
| `DATABASE_CA_CERT` | The Supabase database root certificate PEM text if the pooler TLS chain requires it; either real or `\n`-escaped newlines. |
| `APP_ORIGIN` | The exact public HTTPS origin, e.g. `https://your-site.netlify.app`, without a path or trailing slash. |
| `ACCESS_PASSWORD_HASH` | scrypt hash of the shared password, generated privately with `pnpm auth:setup`. |
| `AUTH_SECRET` | The same stable random hex secret used by the existing sessions. Do not rotate it on every deploy. |

`DATABASE_CA_CERT_PATH` is a local-file alternative only; do not set it on
Netlify. This project uses a short-lived `pg` pool (maximum one connection per
function instance) and unnamed SQL queries. A multi-statement write stays on
one checked-out client from `BEGIN` through `COMMIT` or `ROLLBACK`. It does not
need a new database migration or data import for this hosting change.

The function uses Netlify's default region because the current plan does not
support configuring function regions. The Supabase database remains in Seoul;
cross-region requests may add latency. The browser continues to call relative
`/api` URLs on the same HTTPS
origin. Login and writes require `APP_ORIGIN` to match that exact origin; each
preview hostname would need its own matching setting if previews are to allow
writes. The session cookie is `HttpOnly; Secure; SameSite=Strict` and cannot be
read by browser JavaScript. CSRF tokens are returned only after authentication.

After the first deploy, check that `/api/auth/session` returns JSON HTTP 401
when logged out (rather than HTML), then test login, `/api/data`, one normal
business write, and logout. If database requests fail, inspect the function
logs for missing environment variables, TLS errors, or a stale database
password. Updating environment variables requires a new deploy. Connecting
the GitHub repository through Netlify enables automatic builds on subsequent
pushes to `main`.
