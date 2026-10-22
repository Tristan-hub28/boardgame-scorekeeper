-- Run with: supabase db query --linked --file supabase/tests/20261022_migration_smoke.sql
-- All test business rows are rolled back, including if an assertion fails.
begin;

do $test$
declare
  player_ids uuid[] := array[
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
  ];
  scheme_id uuid := gen_random_uuid();
  room_id uuid := gen_random_uuid();
  round_id uuid := gen_random_uuid();
  test_round uuid;
  snapshot jsonb;
  previous_data jsonb;
  names jsonb := '{}'::jsonb;
  scores jsonb := '{}'::jsonb;
  rejected boolean;
  n integer;
begin
  select count(*) into n from pg_catalog.pg_tables
  where schemaname = 'public' and tablename = any(array[
    'scorekeeper_state', 'players', 'scheme_versions', 'rooms',
    'room_membership_versions', 'room_config_versions', 'rounds',
    'round_players', 'round_revisions', 'write_requests'
  ]);
  if n <> 10 then raise exception 'Expected 10 business tables, found %', n; end if;

  select count(*) into n from pg_catalog.pg_class c
  join pg_catalog.pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public' and c.relname = any(array[
    'scorekeeper_state', 'players', 'scheme_versions', 'rooms',
    'room_membership_versions', 'room_config_versions', 'rounds',
    'round_players', 'round_revisions', 'write_requests'
  ]) and c.relrowsecurity;
  if n <> 10 then raise exception 'RLS is missing on % tables', 10 - n; end if;

  if exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public' and tablename = any(array[
      'scorekeeper_state', 'players', 'scheme_versions', 'rooms',
      'room_membership_versions', 'room_config_versions', 'rounds',
      'round_players', 'round_revisions', 'write_requests'
    ])
  ) then raise exception 'Unexpected business table RLS policy'; end if;
  if pg_catalog.has_table_privilege('anon', 'public.players', 'SELECT') or
     pg_catalog.has_table_privilege('anon', 'public.players', 'INSERT') or
     pg_catalog.has_table_privilege('authenticated', 'public.rounds', 'SELECT') then
    raise exception 'Anonymous or authenticated role has business access';
  end if;
  if not pg_catalog.has_table_privilege('service_role', 'public.players', 'SELECT') or
     not pg_catalog.has_table_privilege('service_role', 'public.rounds', 'INSERT') then
    raise exception 'Server role is missing required access';
  end if;

  for n in 1..6 loop
    insert into public.players (id, name)
      values (player_ids[n], 'Migration test ' || n);
  end loop;
  snapshot := pg_catalog.jsonb_build_object(
    'id', scheme_id::text, 'version', 1, 'name', 'Migration test',
    'gameType', 'baohuang', 'createdAt', now()::text,
    'base', pg_catalog.jsonb_build_object(
      'royal', pg_catalog.jsonb_build_object('emperor', 3, 'guard', 3, 'civilian', -2),
      'draw', pg_catalog.jsonb_build_object('emperor', 0, 'guard', 0, 'civilian', 0),
      'civilian', pg_catalog.jsonb_build_object('emperor', -3, 'guard', -3, 'civilian', 2)
    ),
    'bonuses', pg_catalog.jsonb_build_array(0, 0, 0, 0, 0),
    'adjustments', pg_catalog.jsonb_build_object('emperor', 0, 'guard', 0, 'civilian', 0),
    'multiplier', 1
  );
  insert into public.scheme_versions (scheme_id, version, name, scheme_snapshot)
    values (scheme_id, 1, 'Migration test', snapshot);
  insert into public.rooms (id, name) values (room_id, 'Migration test');
  insert into public.room_membership_versions (
    room_id, version, player_1_id, player_2_id, player_3_id,
    player_4_id, player_5_id
  ) values (
    room_id, 1, player_ids[1], player_ids[2], player_ids[3],
    player_ids[4], player_ids[5]
  );
  insert into public.room_config_versions (
    room_id, version, scheme_id, scheme_version, mode
  ) values (room_id, 1, scheme_id, 1, 'standard');
  set constraints all immediate;

  rejected := false;
  begin
    insert into public.room_membership_versions (
      room_id, version, player_1_id, player_2_id, player_3_id,
      player_4_id, player_5_id
    ) values (
      room_id, 2, player_ids[1], player_ids[1], player_ids[3],
      player_ids[4], player_ids[5]
    );
  exception when check_violation then rejected := true;
  end;
  if not rejected then raise exception 'Duplicate player lineup was accepted'; end if;

  rejected := false;
  begin
    insert into public.room_membership_versions (
      room_id, version, player_1_id, player_2_id, player_3_id,
      player_4_id, player_5_id
    ) values (
      room_id, 2, gen_random_uuid(), player_ids[2], player_ids[3],
      player_ids[4], player_ids[5]
    );
  exception when foreign_key_violation then rejected := true;
  end;
  if not rejected then raise exception 'Unknown player FK was accepted'; end if;

  rejected := false;
  begin
    insert into public.scheme_versions (scheme_id, version, name, scheme_snapshot)
      values (scheme_id, 1, 'Migration test', snapshot);
  exception when unique_violation then rejected := true;
  end;
  if not rejected then raise exception 'Duplicate scheme version was accepted'; end if;

  set constraints all deferred;
  insert into public.rounds (
    id, room_id, number, membership_version, config_version,
    scheme_id, scheme_version, scheme_snapshot, mode,
    emperor_id, guard_id, outcome
  ) values (
    round_id, room_id, 1, 1, 1, scheme_id, 1, snapshot,
    'standard', player_ids[1], player_ids[2], 'royal'
  );
  for n in 1..5 loop
    insert into public.round_players (
      round_id, player_id, seat_index, finish_rank,
      player_name_snapshot, auto_score, final_score
    ) values (
      round_id, player_ids[n], n, n, 'Migration test ' || n,
      case when n <= 2 then 3 else -2 end,
      case when n <= 2 then 3 else -2 end
    );
  end loop;
  set constraints all immediate;
  test_round := round_id;

  for n in 1..5 loop
    names := names || pg_catalog.jsonb_build_object(
      player_ids[n]::text, 'Migration test ' || n
    );
    scores := scores || pg_catalog.jsonb_build_object(
      player_ids[n]::text, case when n <= 2 then 3 else -2 end
    );
  end loop;
  previous_data := pg_catalog.jsonb_build_object(
    'playerIds', to_jsonb(player_ids[1:5]), 'playerNames', names,
    'emperorId', player_ids[1]::text, 'guardId', player_ids[2]::text,
    'order', to_jsonb(player_ids[1:5]), 'outcome', 'royal',
    'scheme', snapshot, 'mode', 'standard',
    'autoScores', scores, 'finalScores', scores, 'adjustmentReason', ''
  );
  insert into public.round_revisions (
    round_id, previous_version, reason, previous_rule_version, previous_data
  ) values (round_id, 0, 'Migration test edit', 1, previous_data);
  update public.rounds set row_version = 1, updated_at = now(),
    adjustment_reason = 'Migration test edit' where id = round_id;
  -- Historical corrections may exchange two finish ranks in one transaction.
  update public.round_players set
    finish_rank = case finish_rank when 1 then 2 when 2 then 1 else finish_rank end,
    round_version = round_version + 1
    where public.round_players.round_id = test_round;
  set constraints all immediate;

  rejected := false;
  begin
    update public.round_revisions as h set reason = 'Overwrite'
      where h.round_id = test_round;
  exception when raise_exception then rejected := true;
  end;
  if not rejected then raise exception 'Historical revision was mutable'; end if;

  update public.rounds set row_version = 2, revoked_at = now(),
    revoke_reason = 'Migration test revoke' where id = round_id;
  set constraints all immediate;

  rejected := false;
  begin
    set constraints all deferred;
    insert into public.rounds (
      room_id, number, membership_version, config_version,
      scheme_id, scheme_version, scheme_snapshot, mode,
      emperor_id, guard_id, outcome
    ) values (
      room_id, 2, 1, 1, scheme_id, 1, snapshot,
      'standard', player_ids[1], player_ids[2], 'royal'
    ) returning id into round_id;
    insert into public.round_players (
      round_id, player_id, seat_index, finish_rank,
      player_name_snapshot, auto_score, final_score
    ) values (round_id, player_ids[1], 1, 1, 'Migration test 1', 3, 3);
    insert into public.round_players (
      round_id, player_id, seat_index, finish_rank,
      player_name_snapshot, auto_score, final_score
    ) values (round_id, player_ids[2], 2, 1, 'Migration test 2', 3, 3);
    set constraints round_players_round_id_finish_rank_key immediate;
  exception when unique_violation then rejected := true;
  end;
  if not rejected then raise exception 'Duplicate finish rank was accepted'; end if;

  rejected := false;
  begin
    set constraints all deferred;
    insert into public.rounds (
      room_id, number, membership_version, config_version,
      scheme_id, scheme_version, scheme_snapshot, mode,
      emperor_id, guard_id, outcome
    ) values (
      room_id, 3, 1, 1, scheme_id, 1, snapshot,
      'standard', player_ids[1], player_ids[2], 'royal'
    ) returning id into round_id;
    for n in 1..4 loop
      insert into public.round_players (
        round_id, player_id, seat_index, finish_rank,
        player_name_snapshot, auto_score, final_score
      ) values (
        round_id, player_ids[n], n, n, 'Migration test ' || n,
        case when n <= 2 then 3 else -2 end,
        case when n <= 2 then 3 else -2 end
      );
    end loop;
    set constraints all immediate;
  exception when raise_exception then rejected := true;
  end;
  if not rejected then raise exception 'Four-player round was accepted'; end if;
end;
$test$;

rollback;
