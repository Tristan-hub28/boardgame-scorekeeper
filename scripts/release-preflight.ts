import { getPool } from "../server/database";

const pool = getPool();
try {
  const migrations = await pool.query("select version from supabase_migrations.schema_migrations order by version");
  const tables = await pool.query(`select
    to_regclass('public.gouji_rounds') is not null as gouji,
    to_regclass('public.guandan_entries') is not null as guandan,
    to_regclass('public.doudizhu_rounds') is not null as doudizhu`);
  const counts = await pool.query(`select
    (select count(*) from public.players) as players,
    (select count(*) from public.rooms) as rooms,
    (select count(*) from public.rounds) as baohuang_rounds`);
  process.stdout.write(JSON.stringify({ migrations: migrations.rows.map(row => row.version),
    tables: tables.rows[0], counts: counts.rows[0] }) + "\n");
} finally {
  await pool.end();
}
