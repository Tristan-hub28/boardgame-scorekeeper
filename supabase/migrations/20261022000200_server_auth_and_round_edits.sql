-- Web V0.2 server-only authentication state. No existing business rows are changed.
-- The HTTP server owns these tables; anon/authenticated never receive access.
create table public.access_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  csrf_hash text not null check (csrf_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at > created_at)
);
create index access_sessions_expires_at_idx on public.access_sessions (expires_at);

-- A keyed digest of the client IP, never a raw IP address. A single row is
-- locked during each login attempt so limits work across function instances.
create table public.login_attempts (
  client_key text primary key check (client_key ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null default now(),
  failed_count integer not null default 0 check (failed_count >= 0),
  blocked_until timestamptz,
  last_attempt_at timestamptz not null default now()
);

alter table public.access_sessions enable row level security;
alter table public.login_attempts enable row level security;
revoke all on public.access_sessions, public.login_attempts from public, anon, authenticated, service_role;
grant select, insert, update on public.access_sessions to service_role;
grant select, insert, update on public.login_attempts to service_role;

-- A historical edit can swap finish ranks. This uniqueness check must run at
-- transaction commit, after all five participant rows have been updated.
alter table public.round_players drop constraint round_players_round_id_finish_rank_key;
alter table public.round_players add constraint round_players_round_id_finish_rank_key
  unique (round_id, finish_rank) deferrable initially deferred;
