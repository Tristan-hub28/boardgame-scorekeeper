-- Atomic full-room replacement. Only the server's shared authenticated session
-- may enter this path; the caller still owns the surrounding transaction.
create table public.full_restore_batches (
  request_id uuid primary key,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  session_hash text not null check (session_hash ~ '^[0-9a-f]{64}$'),
  result_data jsonb not null,
  committed_at timestamptz not null default now()
);
alter table public.full_restore_batches enable row level security;
revoke all on public.full_restore_batches from public, anon, authenticated, service_role;
grant select, insert on public.full_restore_batches to service_role;
create trigger full_restore_batches_immutable before update or delete on public.full_restore_batches
  for each row execute function scorekeeper_private.reject_history_change();

create function scorekeeper_private.guard_full_restore_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  if tg_table_name in ('gouji_round_players','gouji_round_revisions') then
    select g.room_id into target from public.gouji_rounds r join public.gouji_groups g on g.id=r.group_id where r.id=old.round_id;
  elsif tg_table_name in ('gouji_group_players','gouji_group_revisions') then
    select room_id into target from public.gouji_groups where id=old.group_id;
  elsif tg_table_name='gouji_rounds' then
    select room_id into target from public.gouji_groups where id=old.group_id;
  else target := old.room_id;
  end if;
  if not exists(select 1 from scorekeeper_private.room_delete_context
    where transaction_id=txid_current() and room_id=target) then
    raise exception 'Room history can only be deleted by an authorized whole-room operation';
  end if;
  return old;
end;
$$;
revoke all on function scorekeeper_private.guard_full_restore_delete() from public, anon, authenticated, service_role;

drop trigger gouji_round_guard on public.gouji_rounds;
create trigger gouji_round_guard before update on public.gouji_rounds
  for each row execute function scorekeeper_private.guard_gouji_round_change();
create trigger gouji_round_delete_guard before delete on public.gouji_rounds
  for each row execute function scorekeeper_private.guard_full_restore_delete();
drop trigger gouji_group_guard on public.gouji_groups;
create trigger gouji_group_guard before update on public.gouji_groups
  for each row execute function scorekeeper_private.guard_gouji_group_change();
create trigger gouji_group_delete_guard before delete on public.gouji_groups
  for each row execute function scorekeeper_private.guard_full_restore_delete();
drop trigger gouji_lineup_immutable on public.gouji_room_lineups;
create trigger gouji_lineup_immutable before update on public.gouji_room_lineups
  for each row execute function scorekeeper_private.reject_history_change();
create trigger gouji_lineup_delete_guard before delete on public.gouji_room_lineups
  for each row execute function scorekeeper_private.guard_full_restore_delete();
drop trigger gouji_lineup_players_immutable on public.gouji_lineup_players;
create trigger gouji_lineup_players_immutable before update on public.gouji_lineup_players
  for each row execute function scorekeeper_private.reject_history_change();
create trigger gouji_lineup_players_delete_guard before delete on public.gouji_lineup_players
  for each row execute function scorekeeper_private.guard_full_restore_delete();
drop trigger gouji_group_revisions_immutable on public.gouji_group_revisions;
create trigger gouji_group_revisions_immutable before update on public.gouji_group_revisions
  for each row execute function scorekeeper_private.reject_history_change();
create trigger gouji_group_revisions_delete_guard before delete on public.gouji_group_revisions
  for each row execute function scorekeeper_private.guard_full_restore_delete();
drop trigger gouji_round_revisions_immutable on public.gouji_round_revisions;
create trigger gouji_round_revisions_immutable before update on public.gouji_round_revisions
  for each row execute function scorekeeper_private.reject_history_change();
create trigger gouji_round_revisions_delete_guard before delete on public.gouji_round_revisions
  for each row execute function scorekeeper_private.guard_full_restore_delete();
drop trigger guandan_rule_versions_immutable on public.guandan_rule_versions;
create trigger guandan_rule_versions_immutable before update on public.guandan_rule_versions
  for each row execute function scorekeeper_private.reject_history_change();
create trigger guandan_rule_versions_delete_guard before delete on public.guandan_rule_versions
  for each row execute function scorekeeper_private.guard_full_restore_delete();
drop trigger doudizhu_memberships_immutable on public.doudizhu_memberships;
create trigger doudizhu_memberships_immutable before update on public.doudizhu_memberships
  for each row execute function scorekeeper_private.reject_history_change();
create trigger doudizhu_memberships_delete_guard before delete on public.doudizhu_memberships
  for each row execute function scorekeeper_private.guard_full_restore_delete();
drop trigger doudizhu_rule_versions_immutable on public.doudizhu_rule_versions;
create trigger doudizhu_rule_versions_immutable before update on public.doudizhu_rule_versions
  for each row execute function scorekeeper_private.reject_history_change();
create trigger doudizhu_rule_versions_delete_guard before delete on public.doudizhu_rule_versions
  for each row execute function scorekeeper_private.guard_full_restore_delete();

create function public.full_restore_delete_room(target uuid, actor_hash text)
returns void language plpgsql security definer set search_path = '' as $$
declare game text;
begin
  if not exists(select 1 from public.access_sessions where token_hash=actor_hash
    and revoked_at is null and expires_at>now()) then raise exception 'Active session required'; end if;
  select game_type into game from public.rooms where id=target for update;
  if game is null then raise exception 'Room does not exist'; end if;
  insert into scorekeeper_private.room_delete_context values(txid_current(),target);
  set constraints all deferred;
  if game='baohuang' then
    delete from public.round_revisions where round_id in(select id from public.rounds where room_id=target);
    delete from public.round_players where round_id in(select id from public.rounds where room_id=target);
    delete from public.rounds where room_id=target;
    delete from public.room_membership_versions where room_id=target;
    delete from public.room_config_versions where room_id=target;
  elsif game='gouji' then
    delete from public.gouji_round_revisions where round_id in
      (select r.id from public.gouji_rounds r join public.gouji_groups g on g.id=r.group_id where g.room_id=target);
    delete from public.gouji_round_players where round_id in
      (select r.id from public.gouji_rounds r join public.gouji_groups g on g.id=r.group_id where g.room_id=target);
    delete from public.gouji_rounds where group_id in(select id from public.gouji_groups where room_id=target);
    delete from public.gouji_group_revisions where group_id in(select id from public.gouji_groups where room_id=target);
    delete from public.gouji_group_players where group_id in(select id from public.gouji_groups where room_id=target);
    delete from public.gouji_groups where room_id=target;
    delete from public.gouji_room_configs where room_id=target;
    delete from public.gouji_lineup_players where room_id=target;
    delete from public.gouji_room_lineups where room_id=target;
  elsif game='guandan' then
    delete from public.guandan_entries where room_id=target;
    delete from public.guandan_rule_versions where room_id=target;
    delete from public.guandan_room_configs where room_id=target;
  elsif game='doudizhu' then
    delete from public.doudizhu_rounds where room_id=target;
    delete from public.doudizhu_rule_versions where room_id=target;
    delete from public.doudizhu_memberships where room_id=target;
    delete from public.doudizhu_room_configs where room_id=target;
  end if;
  delete from public.rooms where id=target;
  delete from scorekeeper_private.room_delete_context where transaction_id=txid_current();
end;
$$;
revoke all on function public.full_restore_delete_room(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.full_restore_delete_room(uuid,text) to service_role;

create function public.full_restore_reset_players(actor_hash text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.access_sessions where token_hash=actor_hash
    and revoked_at is null and expires_at>now()) then raise exception 'Active session required'; end if;
  if exists(select 1 from public.rooms) then raise exception 'All rooms must be removed before resetting players'; end if;
  delete from public.players;
end;
$$;
revoke all on function public.full_restore_reset_players(text) from public, anon, authenticated, service_role;
grant execute on function public.full_restore_reset_players(text) to service_role;
