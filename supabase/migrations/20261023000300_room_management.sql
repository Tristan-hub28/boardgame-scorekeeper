-- Ended-room management. No room or historical round is deleted by this migration.
alter table public.rooms add column archived_at timestamptz;
alter table public.rooms add constraint rooms_archive_ended_check
  check (archived_at is null or (status = 'ended' and archived_at >= ended_at));

-- Private transaction-scoped capability. Application roles cannot create it.
create table scorekeeper_private.room_delete_context (
  transaction_id bigint primary key,
  room_id uuid not null
);
revoke all on scorekeeper_private.room_delete_context from public, anon, authenticated, service_role;

create table public.room_deletions (
  request_id uuid primary key,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  session_hash text not null check (session_hash ~ '^[0-9a-f]{64}$'),
  room_id uuid not null,
  deleted_at timestamptz not null default now(),
  result_data jsonb not null
);
alter table public.room_deletions enable row level security;
revoke all on public.room_deletions from public, anon, authenticated, service_role;
grant select on public.room_deletions to service_role;
create trigger room_deletions_immutable before update or delete on public.room_deletions
  for each row execute function scorekeeper_private.reject_history_change();

create function scorekeeper_private.guard_room_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  if tg_table_name = 'rooms' then target := old.id;
  elsif tg_table_name in ('round_players','round_revisions') then
    select room_id into target from public.rounds where id = old.round_id;
  else target := old.room_id;
  end if;
  if not exists (select 1 from scorekeeper_private.room_delete_context
    where transaction_id = txid_current() and room_id = target) then
    raise exception 'Room history can only be deleted by an authorized whole-room operation';
  end if;
  return old;
end;
$$;
revoke all on function scorekeeper_private.guard_room_delete() from public, anon, authenticated, service_role;

-- Keep all UPDATE guards unchanged. Only DELETE gets a narrowly scoped guard.
drop trigger rounds_guard on public.rounds;
create trigger rounds_guard before update on public.rounds for each row execute function scorekeeper_private.guard_round_change();
drop trigger round_players_guard on public.round_players;
create trigger round_players_guard before update on public.round_players for each row execute function scorekeeper_private.guard_round_player_change();
drop trigger room_membership_versions_immutable on public.room_membership_versions;
create trigger room_membership_versions_immutable before update on public.room_membership_versions for each row execute function scorekeeper_private.reject_history_change();
drop trigger room_config_versions_immutable on public.room_config_versions;
create trigger room_config_versions_immutable before update on public.room_config_versions for each row execute function scorekeeper_private.reject_history_change();
drop trigger round_revisions_immutable on public.round_revisions;
create trigger round_revisions_immutable before update on public.round_revisions for each row execute function scorekeeper_private.reject_history_change();
create trigger rooms_delete_guard before delete on public.rooms for each row execute function scorekeeper_private.guard_room_delete();
create trigger rounds_delete_guard before delete on public.rounds for each row execute function scorekeeper_private.guard_room_delete();
create trigger round_players_delete_guard before delete on public.round_players for each row execute function scorekeeper_private.guard_room_delete();
create trigger round_revisions_delete_guard before delete on public.round_revisions for each row execute function scorekeeper_private.guard_room_delete();
create trigger membership_delete_guard before delete on public.room_membership_versions for each row execute function scorekeeper_private.guard_room_delete();
create trigger config_delete_guard before delete on public.room_config_versions for each row execute function scorekeeper_private.guard_room_delete();

-- Purge only the target room's copies, including skipped/conflicting import sources.
-- A single import item can contain snapshots of different rooms: inspect each field.
create function scorekeeper_private.redact_room_snapshot(v jsonb, kind text, target uuid)
returns jsonb language sql immutable set search_path = '' as $$
  select case when
    (kind = 'room' and v->>'id' = target::text) or
    (kind in ('membership','config') and v->>'roomId' = target::text) or
    (kind = 'round' and v->'round'->>'roomId' = target::text)
  then jsonb_build_object('redacted',true,'sha256',encode(sha256(convert_to(v::text,'UTF8')),'hex')) else v end
$$;
revoke all on function scorekeeper_private.redact_room_snapshot(jsonb,text,uuid) from public, anon, authenticated, service_role;
create function scorekeeper_private.guard_import_redaction()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target uuid; expected jsonb;
begin
  if tg_op <> 'UPDATE' then raise exception 'Import audit is immutable'; end if;
  select room_id into target from scorekeeper_private.room_delete_context where transaction_id = txid_current();
  if target is null then raise exception 'Import audit is immutable'; end if;
  expected := to_jsonb(old) || jsonb_build_object(
    'before_data',scorekeeper_private.redact_room_snapshot(old.before_data,old.kind,target),
    'source_data',scorekeeper_private.redact_room_snapshot(old.source_data,old.kind,target),
    'after_data',scorekeeper_private.redact_room_snapshot(old.after_data,old.kind,target));
  if to_jsonb(new) is distinct from expected then raise exception 'Only scoped audit redaction is allowed'; end if;
  return new;
end;
$$;
revoke all on function scorekeeper_private.guard_import_redaction() from public, anon, authenticated, service_role;
drop trigger import_items_immutable on public.import_items;
create trigger import_items_immutable before update or delete on public.import_items
  for each row execute function scorekeeper_private.guard_import_redaction();

create function public.delete_ended_room(target uuid, confirmed_name text, expected_revision bigint,
  request_id uuid, request_hash text, actor_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare current_revision bigint; room public.rooms%rowtype; prior public.room_deletions%rowtype;
  total integer; revoked integer; members integer; configs integer; revisions integer; participants integer;
  result jsonb;
begin
  -- Defense in depth: HTTP also verifies session, CSRF and a signed preview.
  if not exists (select 1 from public.access_sessions where token_hash = actor_hash
      and revoked_at is null and expires_at > now()) then raise exception 'Active session required'; end if;
  select revision into current_revision from public.scorekeeper_state where id=true for update;
  select * into prior from public.room_deletions d where d.request_id = delete_ended_room.request_id;
  if found then
    if prior.request_hash <> delete_ended_room.request_hash or prior.session_hash <> actor_hash then
      raise exception 'Request ID reused';
    end if;
    return prior.result_data || '{"replayed":true}'::jsonb;
  end if;
  if current_revision <> expected_revision then raise exception 'Stale room deletion version'; end if;
  if exists (select 1 from public.write_requests w where w.request_id = delete_ended_room.request_id)
    or exists (select 1 from public.import_batches i where i.request_id = delete_ended_room.request_id) then
    raise exception 'Request ID reused';
  end if;
  select * into room from public.rooms where id=target for update;
  if not found or room.status <> 'ended' then raise exception 'Only ended rooms can be deleted'; end if;
  if confirmed_name is distinct from room.name then raise exception 'Room name confirmation mismatch'; end if;
  select count(*),count(*) filter(where revoked_at is not null) into total,revoked from public.rounds where room_id=target;
  select count(*) into members from public.room_membership_versions where room_id=target;
  select count(*) into configs from public.room_config_versions where room_id=target;
  select count(*) into revisions from public.round_revisions h join public.rounds r on r.id=h.round_id where r.room_id=target;
  select count(*) into participants from public.round_players p join public.rounds r on r.id=p.round_id where r.room_id=target;
  insert into scorekeeper_private.room_delete_context values(txid_current(),target);
  update public.import_items i set
    before_data=scorekeeper_private.redact_room_snapshot(i.before_data,i.kind,target),
    source_data=scorekeeper_private.redact_room_snapshot(i.source_data,i.kind,target),
    after_data=scorekeeper_private.redact_room_snapshot(i.after_data,i.kind,target)
  where i.before_data is distinct from scorekeeper_private.redact_room_snapshot(i.before_data,i.kind,target)
    or i.source_data is distinct from scorekeeper_private.redact_room_snapshot(i.source_data,i.kind,target)
    or i.after_data is distinct from scorekeeper_private.redact_room_snapshot(i.after_data,i.kind,target);
  -- The two current-version room FKs are deferred until the room is also gone.
  set constraints all deferred;
  delete from public.round_revisions where round_id in (select id from public.rounds where room_id=target);
  delete from public.round_players where round_id in (select id from public.rounds where room_id=target);
  delete from public.rounds where room_id=target;
  delete from public.room_membership_versions where room_id=target;
  delete from public.room_config_versions where room_id=target;
  delete from public.rooms where id=target;
  set constraints all immediate;
  set constraints all deferred;
  delete from scorekeeper_private.room_delete_context where transaction_id=txid_current();
  result := jsonb_build_object('requestId',request_id,'roomId',target,'revision',current_revision+1,
    'counts',jsonb_build_object('rounds',total,'revoked',revoked,'memberships',members,'configs',configs,'revisions',revisions,'participants',participants));
  insert into public.room_deletions(request_id,request_hash,session_hash,room_id,result_data)
    values(request_id,request_hash,actor_hash,target,result);
  update public.scorekeeper_state set revision=current_revision+1,updated_at=now() where id=true;
  return result;
end;
$$;
revoke all on function public.delete_ended_room(uuid,text,bigint,uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.delete_ended_room(uuid,text,bigint,uuid,text,text) to service_role;
