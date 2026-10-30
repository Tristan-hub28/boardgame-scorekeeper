-- Extend the shared room catalog without changing earlier game data.
alter table public.rooms drop constraint rooms_game_type_check;
alter table public.rooms add constraint rooms_game_type_check check (game_type in ('baohuang','gouji','guandan','doudizhu'));
alter table public.rooms drop constraint rooms_game_versions_check;
alter table public.rooms add constraint rooms_game_versions_check check (
  (game_type='baohuang' and current_membership_version is not null and current_config_version is not null)
  or (game_type in ('gouji','guandan','doudizhu') and current_membership_version is null and current_config_version is null));

create table public.doudizhu_room_configs (
  room_id uuid primary key references public.rooms(id) on delete restrict,
  players jsonb not null check (jsonb_typeof(players)='array' and jsonb_array_length(players)=3),
  membership_version integer not null default 1 check (membership_version>0),
  rules jsonb not null check (jsonb_typeof(rules)='object'),
  rules_version integer not null default 1 check (rules_version>0)
);
create table public.doudizhu_memberships (
  room_id uuid not null references public.doudizhu_room_configs(room_id) on delete restrict,
  version integer not null check (version>0),
  players jsonb not null check (jsonb_typeof(players)='array' and jsonb_array_length(players)=3),
  created_at timestamptz not null default now(),
  primary key(room_id,version)
);
create trigger doudizhu_memberships_immutable before update or delete on public.doudizhu_memberships
  for each row execute function scorekeeper_private.reject_history_change();
create table public.doudizhu_rule_versions (
  room_id uuid not null references public.doudizhu_room_configs(room_id) on delete restrict,
  version integer not null check (version>0),
  snapshot jsonb not null,
  created_at timestamptz not null default now(),
  primary key(room_id,version)
);
create trigger doudizhu_rule_versions_immutable before update or delete on public.doudizhu_rule_versions
  for each row execute function scorekeeper_private.reject_history_change();
create table public.doudizhu_rounds (
  id uuid primary key,
  room_id uuid not null references public.doudizhu_room_configs(room_id) on delete restrict,
  sequence integer not null check (sequence>0),
  input jsonb not null,
  rules_snapshot jsonb not null,
  result_snapshot jsonb not null,
  created_by text,
  reason text,
  revoked_at timestamptz,
  revisions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique(room_id,sequence)
);
create index doudizhu_rounds_room_idx on public.doudizhu_rounds(room_id,sequence);
alter table public.doudizhu_room_configs enable row level security;
alter table public.doudizhu_memberships enable row level security;
alter table public.doudizhu_rule_versions enable row level security;
alter table public.doudizhu_rounds enable row level security;
revoke all on public.doudizhu_room_configs,public.doudizhu_memberships,public.doudizhu_rule_versions,public.doudizhu_rounds from public,anon,authenticated,service_role;
grant select,insert,update on public.doudizhu_room_configs to service_role;
grant select,insert on public.doudizhu_memberships,public.doudizhu_rule_versions to service_role;
grant select,insert,update on public.doudizhu_rounds to service_role;
