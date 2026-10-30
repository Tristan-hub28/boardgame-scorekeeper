-- Keep Baohuang/Gouji tables and their historic constraints intact.
alter table public.rooms drop constraint rooms_game_type_check;
alter table public.rooms add constraint rooms_game_type_check check (game_type in ('baohuang','gouji','guandan'));
alter table public.rooms drop constraint rooms_game_versions_check;
alter table public.rooms add constraint rooms_game_versions_check check (
  (game_type='baohuang' and current_membership_version is not null and current_config_version is not null)
  or (game_type in ('gouji','guandan') and current_membership_version is null and current_config_version is null));

create table public.guandan_room_configs (
  room_id uuid primary key references public.rooms(id) on delete restrict,
  lineup jsonb not null check (jsonb_typeof(lineup)='array' and jsonb_array_length(lineup)=4),
  initial_levels jsonb not null check (jsonb_typeof(initial_levels)='array' and jsonb_array_length(initial_levels)=2),
  rules jsonb not null check (jsonb_typeof(rules)='object'),
  rules_version integer not null default 1 check (rules_version>0),
  finished_manually boolean not null default false
);
create table public.guandan_rule_versions (
  room_id uuid not null references public.guandan_room_configs(room_id) on delete restrict,
  version integer not null check (version>0),
  snapshot jsonb not null,
  created_at timestamptz not null default now(),
  primary key (room_id,version)
);
create trigger guandan_rule_versions_immutable before update or delete on public.guandan_rule_versions
  for each row execute function scorekeeper_private.reject_history_change();
create table public.guandan_entries (
  id uuid primary key,
  room_id uuid not null references public.guandan_room_configs(room_id) on delete restrict,
  sequence integer not null check (sequence>0),
  kind text not null check (kind in ('hand','correction')),
  input jsonb not null,
  rules_snapshot jsonb,
  reason text,
  revoked_at timestamptz,
  revisions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (room_id,sequence),
  check ((kind='hand' and rules_snapshot is not null) or (kind='correction' and rules_snapshot is null))
);
create index guandan_entries_room_idx on public.guandan_entries(room_id,sequence);
alter table public.guandan_room_configs enable row level security;
alter table public.guandan_rule_versions enable row level security;
alter table public.guandan_entries enable row level security;
revoke all on public.guandan_room_configs,public.guandan_rule_versions,public.guandan_entries from public,anon,authenticated,service_role;
grant select,insert,update on public.guandan_room_configs to service_role;
grant select,insert on public.guandan_rule_versions to service_role;
grant select,insert,update on public.guandan_entries to service_role;
