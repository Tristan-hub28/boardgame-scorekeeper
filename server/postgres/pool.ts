import pg, { type PoolClient } from "pg";
import { databaseOptions } from "../config";

export type DbClient = PoolClient;
let pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
  // Parsed fields prevent connection-string SSL options overriding CA checks.
  // Supabase's transaction pooler permits short-lived calls; no named prepared queries.
  const options = databaseOptions();
  return (pool ??= new pg.Pool(options));
}
