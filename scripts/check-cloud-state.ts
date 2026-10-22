import { getPool } from "../server/database";

const pool = getPool();
try {
  const state = await pool.query(`
    select
      (select revision from public.scorekeeper_state where id = true) as revision,
      (select count(*) from public.players) as players,
      (select count(*) from public.scheme_versions) as scheme_versions,
      (select count(*) from public.rooms) as rooms,
      (select count(*) from public.room_membership_versions) as room_membership_versions,
      (select count(*) from public.room_config_versions) as room_config_versions,
      (select count(*) from public.rounds) as rounds,
      (select count(*) from public.round_players) as round_players,
      (select count(*) from public.round_revisions) as round_revisions,
      (select count(*) from public.access_sessions) as sessions,
      (select count(*) from public.login_attempts) as login_attempts,
      (select count(*) from public.write_requests) as write_requests
  `);
  const migrations = await pool.query(`
    select version from supabase_migrations.schema_migrations
    where version in ('20261022000100', '20261022000200') order by version
  `);
  process.stdout.write(JSON.stringify({ state: state.rows[0], migrations: migrations.rows.map((r) => r.version) }) + "\n");
} finally {
  await pool.end();
}
