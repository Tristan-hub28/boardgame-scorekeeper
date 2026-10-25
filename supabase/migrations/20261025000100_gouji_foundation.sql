-- Gouji records live beside, never inside, the five-player Baohuang tables.
-- Existing Baohuang rows and scoring constraints are unchanged.
alter table public.rooms drop constraint rooms_game_type_check;
alter table public.rooms add constraint rooms_game_type_check check (game_type in ('baohuang', 'gouji'));
alter table public.rooms alter column current_membership_version drop not null;
alter table public.rooms alter column current_config_version drop not null;
alter table public.rooms add constraint rooms_game_versions_check check (
  (game_type = 'baohuang' and current_membership_version is not null and current_config_version is not null)
  or (game_type = 'gouji' and current_membership_version is null and current_config_version is null)
);

create table public.gouji_scheme_versions (
  scheme_id uuid not null,
  version integer not null check (version > 0),
  name text not null check (length(btrim(name)) between 1 and 100),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  created_at timestamptz not null default now(),
  primary key (scheme_id, version),
  check ((snapshot->>'id' = scheme_id::text) is true),
  check ((snapshot->>'version' = version::text) is true),
  check ((snapshot->>'gameType' = 'gouji') is true)
);
create trigger gouji_scheme_immutable before update or delete on public.gouji_scheme_versions
  for each row execute function scorekeeper_private.reject_history_change();
insert into public.gouji_scheme_versions(scheme_id, version, name, snapshot, created_at) values (
  '00000000-0000-4000-8000-000000000150', 1, '够级默认方案',
  '{"id":"00000000-0000-4000-8000-000000000150","version":1,"name":"够级默认方案","gameType":"gouji","createdAt":"2026-10-25T00:00:00.000Z","rankPoints":[4,2,0,0,-2,-4],"openPoints":2,"unopenedPoints":-2,"openingMode":"personal","burnPoints":2,"firstCounterBurnPoints":4,"counterBurnIncrement":2,"burnMode":"reward","muffPoints":2,"muffMode":"reward","circlePoints":12,"negativeMode":"signed","tieMode":"draw"}'::jsonb,
  '2026-10-25T00:00:00.000Z'
);

create table public.gouji_room_lineups (
  room_id uuid not null references public.rooms(id) on delete restrict,
  version integer not null check (version > 0),
  group_number integer not null check (group_number > 0),
  changed_at timestamptz not null default now(),
  primary key (room_id, version)
);
create table public.gouji_lineup_players (
  room_id uuid not null,
  version integer not null,
  player_id uuid not null references public.players(id) on delete restrict,
  federation text not null check (federation in ('a', 'b')),
  seat_index smallint not null check (seat_index between 1 and 6),
  primary key (room_id, version, player_id),
  unique (room_id, version, seat_index),
  foreign key (room_id, version) references public.gouji_room_lineups(room_id, version) on delete restrict
);
create table public.gouji_room_configs (
  room_id uuid primary key references public.rooms(id) on delete restrict,
  current_lineup_version integer not null check (current_lineup_version > 0),
  scheme_id uuid not null,
  scheme_version integer not null,
  regular_count smallint not null check (regular_count between 1 and 5),
  foreign key (room_id, current_lineup_version) references public.gouji_room_lineups(room_id, version)
    deferrable initially deferred,
  foreign key (scheme_id, scheme_version) references public.gouji_scheme_versions(scheme_id, version)
);

create table public.gouji_groups (
  id uuid primary key,
  room_id uuid not null references public.rooms(id) on delete restrict,
  number integer not null check (number > 0),
  regular_count smallint not null check (regular_count between 1 and 5),
  scheme_id uuid not null,
  scheme_version integer not null,
  scheme_snapshot jsonb not null check (jsonb_typeof(scheme_snapshot) = 'object'),
  status text not null check (status in ('in-progress', 'settled')),
  outcome text check (outcome in ('a', 'b', 'draw')),
  score_a numeric(18,2) not null default 0,
  score_b numeric(18,2) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  config_version integer not null default 0 check (config_version >= 0),
  deleted_at timestamptz,
  delete_reason text,
  unique (room_id, number),
  foreign key (scheme_id, scheme_version) references public.gouji_scheme_versions(scheme_id, version),
  check ((status = 'settled') = (outcome is not null)),
  check ((deleted_at is null and delete_reason is null) or
         (deleted_at is not null and length(btrim(delete_reason)) > 0))
);
create index gouji_groups_room_idx on public.gouji_groups(room_id, number);
create table public.gouji_group_revisions (
  group_id uuid not null references public.gouji_groups(id) on delete restrict,
  previous_version integer not null check (previous_version >= 0),
  edited_at timestamptz not null default now(),
  reason text not null check (length(btrim(reason)) > 0),
  previous_data jsonb not null check (jsonb_typeof(previous_data) = 'object'),
  primary key (group_id, previous_version)
);
create trigger gouji_group_revisions_immutable before update or delete on public.gouji_group_revisions
  for each row execute function scorekeeper_private.reject_history_change();

create table public.gouji_rounds (
  id uuid primary key,
  group_id uuid not null references public.gouji_groups(id) on delete restrict,
  kind text not null check (kind in ('regular', 'extra')),
  slot integer not null check (slot > 0),
  lineup_version integer not null check (lineup_version > 0),
  input jsonb not null check (jsonb_typeof(input) = 'object'),
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoke_reason text,
  excluded_at timestamptz,
  exclude_reason text,
  row_version integer not null default 0 check (row_version >= 0),
  check ((revoked_at is null and revoke_reason is null) or
         (revoked_at is not null and length(btrim(revoke_reason)) > 0)),
  check ((excluded_at is null and exclude_reason is null) or
         (excluded_at is not null and kind = 'extra' and length(btrim(exclude_reason)) > 0))
);
create unique index gouji_round_active_slot_idx on public.gouji_rounds(group_id, kind, slot)
  where revoked_at is null;
create table public.gouji_round_players (
  round_id uuid not null references public.gouji_rounds(id) on delete restrict,
  player_id uuid not null references public.players(id) on delete restrict,
  player_name_snapshot text not null,
  federation text not null check (federation in ('a', 'b')),
  finish_rank smallint not null check (finish_rank between 1 and 6),
  score numeric(18,2) not null,
  primary key (round_id, player_id),
  unique (round_id, finish_rank)
);
create index gouji_round_players_player_idx on public.gouji_round_players(player_id, round_id);
create table public.gouji_round_revisions (
  round_id uuid not null references public.gouji_rounds(id) on delete restrict,
  previous_version integer not null check (previous_version >= 0),
  edited_at timestamptz not null default now(),
  reason text not null check (length(btrim(reason)) > 0),
  previous_data jsonb not null check (jsonb_typeof(previous_data) = 'object'),
  primary key (round_id, previous_version)
);
create trigger gouji_round_revisions_immutable before update or delete on public.gouji_round_revisions
  for each row execute function scorekeeper_private.reject_history_change();
create table public.gouji_group_players (
  group_id uuid not null references public.gouji_groups(id) on delete restrict,
  player_id uuid not null references public.players(id) on delete restrict,
  federation text not null check (federation in ('a', 'b')),
  outcome text not null check (outcome in ('win', 'draw', 'loss')),
  primary key (group_id, player_id)
);

create function scorekeeper_private.guard_gouji_round_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'Gouji rounds cannot be hard deleted'; end if;
  if old.revoked_at is not null then raise exception 'Revoked Gouji rounds are immutable'; end if;
  if new.id is distinct from old.id or new.group_id is distinct from old.group_id or
     new.kind is distinct from old.kind or new.slot is distinct from old.slot or
     new.lineup_version is distinct from old.lineup_version or
     new.created_at is distinct from old.created_at or new.row_version <> old.row_version + 1 then
    raise exception 'Gouji round identity or version changed';
  end if;
  if (new.input is distinct from old.input or new.result is distinct from old.result) and
     not exists(select 1 from public.gouji_round_revisions h
       where h.round_id = old.id and h.previous_version = old.row_version) then
    raise exception 'Gouji round edit is missing its previous revision';
  end if;
  return new;
end;
$$;
create trigger gouji_round_guard before update or delete on public.gouji_rounds
  for each row execute function scorekeeper_private.guard_gouji_round_change();
create function scorekeeper_private.guard_gouji_group_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'Gouji groups cannot be hard deleted'; end if;
  if old.deleted_at is not null then raise exception 'Deleted Gouji groups are immutable'; end if;
  if new.id is distinct from old.id or new.room_id is distinct from old.room_id or
     new.number is distinct from old.number or new.scheme_snapshot is distinct from old.scheme_snapshot or
     new.scheme_id is distinct from old.scheme_id or new.scheme_version is distinct from old.scheme_version or
     new.created_at is distinct from old.created_at then
    raise exception 'Gouji group identity or scheme changed';
  end if;
  if new.regular_count is distinct from old.regular_count and
     not exists(select 1 from public.gouji_group_revisions h
       where h.group_id=old.id and h.previous_version=old.config_version) then
    raise exception 'Gouji group config edit is missing its revision';
  end if;
  return new;
end;
$$;
create trigger gouji_group_guard before update or delete on public.gouji_groups
  for each row execute function scorekeeper_private.guard_gouji_group_change();
create trigger gouji_lineup_immutable before update or delete on public.gouji_room_lineups
  for each row execute function scorekeeper_private.reject_history_change();
create trigger gouji_lineup_players_immutable before update or delete on public.gouji_lineup_players
  for each row execute function scorekeeper_private.reject_history_change();
revoke all on function scorekeeper_private.guard_gouji_round_change() from public, anon, authenticated;
revoke all on function scorekeeper_private.guard_gouji_group_change() from public, anon, authenticated;

alter table public.gouji_scheme_versions enable row level security;
alter table public.gouji_room_lineups enable row level security;
alter table public.gouji_lineup_players enable row level security;
alter table public.gouji_room_configs enable row level security;
alter table public.gouji_groups enable row level security;
alter table public.gouji_group_revisions enable row level security;
alter table public.gouji_rounds enable row level security;
alter table public.gouji_round_players enable row level security;
alter table public.gouji_round_revisions enable row level security;
alter table public.gouji_group_players enable row level security;
revoke all on table public.gouji_scheme_versions, public.gouji_room_lineups,
  public.gouji_lineup_players, public.gouji_room_configs, public.gouji_groups, public.gouji_group_revisions,
  public.gouji_rounds, public.gouji_round_players, public.gouji_round_revisions,
  public.gouji_group_players from public, anon, authenticated, service_role;
grant select, insert on public.gouji_scheme_versions to service_role;
grant select, insert on public.gouji_room_lineups, public.gouji_lineup_players to service_role;
grant select, insert, update on public.gouji_room_configs, public.gouji_groups,
  public.gouji_rounds to service_role;
grant select, insert on public.gouji_group_revisions to service_role;
grant select, insert, update, delete on public.gouji_round_players to service_role;
grant select, insert on public.gouji_round_revisions to service_role;
grant select, insert, delete on public.gouji_group_players to service_role;
