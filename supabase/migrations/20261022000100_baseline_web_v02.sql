-- Web V0.2: empty cloud database. This migration does not read browser data.
-- All data access is through a trusted server using a Supabase secret key.
-- The shared access password and sessions are handled by that server, not stored here.
-- IDs are UUIDs because this new cloud database does not import the V0.1 fallback IDs.

-- Supabase CLI wraps this migration file in one transaction and records it in
-- supabase_migrations.schema_migrations. Do not add an internal COMMIT here.

create schema if not exists scorekeeper_private;
revoke all on schema scorekeeper_private from public, anon, authenticated;

-- One global revision matches the V0.1 single-document concurrency model.
create table public.scorekeeper_state (
  id boolean primary key default true check (id),
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now()
);
insert into public.scorekeeper_state (id, revision) values (true, 0);

create table public.players (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 30 and name = btrim(name)),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- A row stores the full TypeScript Scheme object. Versions are append-only.
-- The application must validate all nine base values, bonuses, adjustments,
-- multiplier, and optional solo configuration with the shared domain rules.
create table public.scheme_versions (
  scheme_id uuid not null,
  version integer not null check (version > 0),
  name text not null check (length(btrim(name)) > 0 and name = btrim(name)),
  game_type text not null default 'baohuang' check (game_type = 'baohuang'),
  scheme_snapshot jsonb not null check (jsonb_typeof(scheme_snapshot) = 'object'),
  created_at timestamptz not null default now(),
  primary key (scheme_id, version),
  check ((scheme_snapshot->>'id' = scheme_id::text) is true),
  check ((scheme_snapshot->>'version' = version::text) is true),
  check ((scheme_snapshot->>'name' = name) is true),
  check ((scheme_snapshot->>'gameType' = game_type) is true)
);

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0 and name = btrim(name)),
  game_type text not null default 'baohuang' check (game_type = 'baohuang'),
  status text not null default 'active' check (status in ('active', 'paused', 'ended')),
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  current_membership_version integer not null default 1 check (current_membership_version > 0),
  current_config_version integer not null default 1 check (current_config_version > 0),
  check ((status = 'ended') = (ended_at is not null))
);

-- Each five-player lineup is one immutable event. The five FK columns keep
-- historical and current participants referentially intact after a swap.
create table public.room_membership_versions (
  room_id uuid not null references public.rooms(id) on delete restrict,
  version integer not null check (version > 0),
  changed_at timestamptz not null default now(),
  player_1_id uuid not null references public.players(id) on delete restrict,
  player_2_id uuid not null references public.players(id) on delete restrict,
  player_3_id uuid not null references public.players(id) on delete restrict,
  player_4_id uuid not null references public.players(id) on delete restrict,
  player_5_id uuid not null references public.players(id) on delete restrict,
  primary key (room_id, version),
  check (
    player_1_id <> player_2_id and player_1_id <> player_3_id and
    player_1_id <> player_4_id and player_1_id <> player_5_id and
    player_2_id <> player_3_id and player_2_id <> player_4_id and
    player_2_id <> player_5_id and player_3_id <> player_4_id and
    player_3_id <> player_5_id and player_4_id <> player_5_id
  )
);

create table public.room_config_versions (
  room_id uuid not null references public.rooms(id) on delete restrict,
  version integer not null check (version > 0),
  changed_at timestamptz not null default now(),
  scheme_id uuid not null,
  scheme_version integer not null,
  mode text not null check (mode in ('standard', 'combined')),
  primary key (room_id, version),
  foreign key (scheme_id, scheme_version)
    references public.scheme_versions(scheme_id, version) on delete restrict
);

-- Deferred because a room and its initial membership/configuration are
-- inserted together in one transaction.
alter table public.rooms add constraint rooms_current_membership_fk
  foreign key (id, current_membership_version)
  references public.room_membership_versions(room_id, version)
  deferrable initially deferred;
alter table public.rooms add constraint rooms_current_config_fk
  foreign key (id, current_config_version)
  references public.room_config_versions(room_id, version)
  deferrable initially deferred;

-- Keep original date and number through corrections; monthly rankings use
-- created_at in Asia/Shanghai, as in V0.1. Revoked rounds remain here.
create table public.rounds (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete restrict,
  number integer not null check (number > 0),
  game_type text not null default 'baohuang' check (game_type = 'baohuang'),
  membership_version integer not null,
  config_version integer not null,
  rule_version integer not null default 1 check (rule_version = 1),
  scheme_id uuid not null,
  scheme_version integer not null,
  scheme_snapshot jsonb not null check (jsonb_typeof(scheme_snapshot) = 'object'),
  mode text not null check (mode in ('standard', 'combined')),
  emperor_id uuid not null references public.players(id) on delete restrict,
  guard_id uuid not null references public.players(id) on delete restrict,
  outcome text not null check (outcome in ('royal', 'draw', 'civilian')),
  adjustment_reason text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoke_reason text,
  row_version bigint not null default 0 check (row_version >= 0),
  unique (room_id, number),
  foreign key (room_id, membership_version)
    references public.room_membership_versions(room_id, version) on delete restrict,
  foreign key (room_id, config_version)
    references public.room_config_versions(room_id, version) on delete restrict,
  foreign key (scheme_id, scheme_version)
    references public.scheme_versions(scheme_id, version) on delete restrict,
  check ((scheme_snapshot->>'id' = scheme_id::text) is true),
  check ((scheme_snapshot->>'version' = scheme_version::text) is true),
  check ((revoked_at is null and revoke_reason is null) or
         (revoked_at is not null and length(btrim(revoke_reason)) > 0)),
  check (updated_at >= created_at)
);
create index rounds_created_at_idx on public.rounds (created_at);
create index rounds_room_created_at_idx on public.rounds (room_id, created_at);

-- Current effective data, exactly one row for each of five participants.
-- seat_index is the membership order; finish_rank is the game result order.
create table public.round_players (
  round_id uuid not null references public.rounds(id) on delete restrict,
  player_id uuid not null references public.players(id) on delete restrict,
  seat_index smallint not null check (seat_index between 1 and 5),
  finish_rank smallint not null check (finish_rank between 1 and 5),
  player_name_snapshot text not null check (length(btrim(player_name_snapshot)) > 0),
  auto_score numeric(18, 2) not null check (abs(auto_score) <= 10000000000000),
  final_score numeric(18, 2) not null check (abs(final_score) <= 10000000000000),
  round_version bigint not null default 0 check (round_version >= 0),
  primary key (round_id, player_id),
  unique (round_id, seat_index),
  unique (round_id, finish_rank)
);
create index round_players_player_idx on public.round_players (player_id, round_id);

-- Every edit saves the complete previous RoundData, including old nicknames,
-- order, outcome, scoring scheme, mode, scores and adjustment reason.
create table public.round_revisions (
  round_id uuid not null references public.rounds(id) on delete restrict,
  previous_version bigint not null check (previous_version >= 0),
  edited_at timestamptz not null default now(),
  reason text not null check (length(btrim(reason)) > 0),
  previous_rule_version integer not null check (previous_rule_version > 0),
  previous_data jsonb not null check (jsonb_typeof(previous_data) = 'object'),
  primary key (round_id, previous_version)
);

-- One ID per user action. A retry must use the same ID and request_hash.
-- The server can return result_data for a completed retry without writing twice.
create table public.write_requests (
  request_id uuid primary key,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  action text not null check (length(btrim(action)) > 0),
  expected_revision bigint not null check (expected_revision >= 0),
  committed_revision bigint not null,
  result_data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(result_data) = 'object'),
  committed_at timestamptz not null default now(),
  check (committed_revision = expected_revision + 1)
);

-- Prevent history or rule snapshots from being rewritten after insertion.
create function scorekeeper_private.reject_history_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Scorekeeper history rows are immutable';
end;
$$;
create trigger scheme_versions_immutable before update or delete on public.scheme_versions
  for each row execute function scorekeeper_private.reject_history_change();
create trigger room_membership_versions_immutable before update or delete on public.room_membership_versions
  for each row execute function scorekeeper_private.reject_history_change();
create trigger room_config_versions_immutable before update or delete on public.room_config_versions
  for each row execute function scorekeeper_private.reject_history_change();
create trigger round_revisions_immutable before update or delete on public.round_revisions
  for each row execute function scorekeeper_private.reject_history_change();
create trigger write_requests_immutable before update or delete on public.write_requests
  for each row execute function scorekeeper_private.reject_history_change();

create function scorekeeper_private.guard_round_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Rounds cannot be deleted; use revocation';
  end if;
  if old.revoked_at is not null then
    raise exception 'Revoked rounds cannot be changed';
  end if;
  if new.id is distinct from old.id or new.room_id is distinct from old.room_id or
     new.number is distinct from old.number or new.game_type is distinct from old.game_type or
     new.membership_version is distinct from old.membership_version or
     new.config_version is distinct from old.config_version or
     new.rule_version is distinct from old.rule_version or
     new.scheme_id is distinct from old.scheme_id or
     new.scheme_version is distinct from old.scheme_version or
     new.scheme_snapshot is distinct from old.scheme_snapshot or
     new.mode is distinct from old.mode or new.created_at is distinct from old.created_at or
     new.row_version <> old.row_version + 1 then
    raise exception 'Round identity, original rules and version must be preserved';
  end if;
  if new.revoked_at is not null and
     (new.updated_at is distinct from old.updated_at or
      new.emperor_id is distinct from old.emperor_id or
      new.guard_id is distinct from old.guard_id or
      new.outcome is distinct from old.outcome or
      new.adjustment_reason is distinct from old.adjustment_reason) then
    raise exception 'Revocation may only add its reason and time';
  end if;
  return new;
end;
$$;
create trigger rounds_guard before update or delete on public.rounds
  for each row execute function scorekeeper_private.guard_round_change();

create function scorekeeper_private.guard_round_player_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Round participants cannot be deleted';
  end if;
  if new.round_id is distinct from old.round_id or
     new.player_id is distinct from old.player_id or
     new.seat_index is distinct from old.seat_index or
     new.player_name_snapshot is distinct from old.player_name_snapshot or
     new.round_version <> old.round_version + 1 then
    raise exception 'Round participant identity and version must be preserved';
  end if;
  return new;
end;
$$;
create trigger round_players_guard before update or delete on public.round_players
  for each row execute function scorekeeper_private.guard_round_player_change();

-- Structural checks deferred until transaction commit so a round and its five
-- participant rows can be inserted or revised atomically. The TypeScript
-- calculator remains responsible for computing and checking exact scores.
create function scorekeeper_private.assert_round_integrity()
returns trigger language plpgsql set search_path = '' as $$
declare
  target_id uuid;
  r public.rounds%rowtype;
  lineup public.room_membership_versions%rowtype;
  config public.room_config_versions%rowtype;
  participant_count integer;
  emperor_rank integer;
  guard_rank integer;
  expected_outcome text;
  actual_ids uuid[];
begin
  if tg_table_name = 'rounds' then
    target_id := new.id;
  elsif tg_op = 'DELETE' then
    target_id := old.round_id;
  else
    target_id := new.round_id;
  end if;
  select * into r from public.rounds where id = target_id;
  if not found then
    return null;
  end if;
  select * into lineup from public.room_membership_versions
    where room_id = r.room_id and version = r.membership_version;
  select * into config from public.room_config_versions
    where room_id = r.room_id and version = r.config_version;
  select count(*), array_agg(player_id order by seat_index),
         max(finish_rank) filter (where player_id = r.emperor_id),
         max(finish_rank) filter (where player_id = r.guard_id)
    into participant_count, actual_ids, emperor_rank, guard_rank
    from public.round_players where round_id = target_id;
  if participant_count <> 5 or emperor_rank is null or guard_rank is null or
     actual_ids is distinct from array[
       lineup.player_1_id, lineup.player_2_id, lineup.player_3_id,
       lineup.player_4_id, lineup.player_5_id
     ] or
     config.scheme_id is distinct from r.scheme_id or
     config.scheme_version is distinct from r.scheme_version or
     config.mode is distinct from r.mode or
     not exists (
       select 1 from public.scheme_versions s
       where s.scheme_id = r.scheme_id and s.version = r.scheme_version
         and s.scheme_snapshot = r.scheme_snapshot
     ) or
     (exists (
       select 1 from public.round_players p
       where p.round_id = target_id and p.auto_score <> p.final_score
     ) and length(btrim(r.adjustment_reason)) = 0)
  then
    raise exception 'Round % has inconsistent participants or scoring snapshot', target_id;
  end if;
  if tg_table_name = 'round_players' and tg_op <> 'DELETE' then
    if new.round_version <> r.row_version then
      raise exception 'Round participant % is outside its round revision', new.player_id;
    end if;
  end if;
  if tg_table_name = 'rounds' and tg_op = 'UPDATE' then
    if new.revoked_at is null and not exists (
      select 1 from public.round_revisions h
      where h.round_id = target_id and h.previous_version = old.row_version
    ) then
      raise exception 'Round % edit is missing its previous revision', target_id;
    end if;
  end if;
  if r.emperor_id = r.guard_id then
    expected_outcome := case emperor_rank when 1 then 'royal'
      when 2 then 'draw' else 'civilian' end;
  else
    expected_outcome := case
      when emperor_rank <= 3 and guard_rank <= 3 then 'royal'
      when emperor_rank >= 3 and guard_rank >= 3 then 'civilian'
      else 'draw' end;
  end if;
  if expected_outcome is distinct from r.outcome then
    raise exception 'Round % has an invalid outcome', target_id;
  end if;
  return null;
end;
$$;
create constraint trigger rounds_integrity
  after insert or update on public.rounds deferrable initially deferred
  for each row execute function scorekeeper_private.assert_round_integrity();
create constraint trigger round_players_integrity
  after insert or update or delete on public.round_players deferrable initially deferred
  for each row execute function scorekeeper_private.assert_round_integrity();

-- No anon or Supabase Auth role receives table privileges or RLS policies.
-- The server's secret key maps to service_role, which bypasses RLS. It must
-- never be shipped in Vite variables or used by a browser Supabase client.
-- Explicit REVOKE overrides Supabase's public-schema default table grants for
-- these ten tables. Future migrations must repeat this for any new table;
-- changing project-wide default privileges here could affect unrelated apps.
alter table public.scorekeeper_state enable row level security;
alter table public.players enable row level security;
alter table public.scheme_versions enable row level security;
alter table public.rooms enable row level security;
alter table public.room_membership_versions enable row level security;
alter table public.room_config_versions enable row level security;
alter table public.rounds enable row level security;
alter table public.round_players enable row level security;
alter table public.round_revisions enable row level security;
alter table public.write_requests enable row level security;

revoke all on table
  public.scorekeeper_state, public.players, public.scheme_versions,
  public.rooms, public.room_membership_versions, public.room_config_versions,
  public.rounds, public.round_players, public.round_revisions,
  public.write_requests
from public, anon, authenticated;
revoke all on table
  public.scorekeeper_state, public.players, public.scheme_versions,
  public.rooms, public.room_membership_versions, public.room_config_versions,
  public.rounds, public.round_players, public.round_revisions,
  public.write_requests
from service_role;
grant select, update on public.scorekeeper_state to service_role;
grant select, insert, update, delete on public.players to service_role;
grant select, insert on public.scheme_versions to service_role;
grant select, insert, update on public.rooms to service_role;
grant select, insert on public.room_membership_versions to service_role;
grant select, insert on public.room_config_versions to service_role;
grant select, insert, update on public.rounds to service_role;
grant select, insert, update on public.round_players to service_role;
grant select, insert on public.round_revisions to service_role;
grant select, insert on public.write_requests to service_role;
revoke all on function scorekeeper_private.reject_history_change() from public, anon, authenticated;
revoke all on function scorekeeper_private.guard_round_change() from public, anon, authenticated;
revoke all on function scorekeeper_private.guard_round_player_change() from public, anon, authenticated;
revoke all on function scorekeeper_private.assert_round_integrity() from public, anon, authenticated;

-- Future server transaction protocol (not implemented in this migration):
-- BEGIN; SELECT revision FROM scorekeeper_state WHERE id FOR UPDATE;
-- If request_id already exists, compare request_hash and replay result_data.
-- Otherwise reject a stale expected_revision; validate with TypeScript domain
-- rules; insert/update all affected rows and any historical snapshot; insert
-- write_requests; increment state.revision once; COMMIT. A single PostgREST
-- call per row is not an atomic substitute for this transaction.
