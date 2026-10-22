-- Web V0.3 normal baohuang rules. No historical rows or scores are rewritten.
-- Version 1 remains valid for existing rounds and their historical edits.
-- Keep default 1 so the running V0.2 API can still write during rollout.
-- V0.3 explicitly writes version 2 for new rounds.
alter table public.rounds drop constraint rounds_rule_version_check;
alter table public.rounds add constraint rounds_rule_version_check
  check (rule_version in (1, 2));

create or replace function scorekeeper_private.assert_round_integrity()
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
  elsif r.rule_version = 2 then
    expected_outcome := case
      when (least(emperor_rank, guard_rank), greatest(emperor_rank, guard_rank))
        in ((1,2), (1,3), (1,4), (2,3)) then 'royal'
      when (least(emperor_rank, guard_rank), greatest(emperor_rank, guard_rank))
        in ((1,5), (2,4)) then 'draw'
      else 'civilian' end;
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
