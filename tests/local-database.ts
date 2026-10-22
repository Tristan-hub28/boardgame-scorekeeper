import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import type { DbClient } from "../server/database";

// A disposable PostgreSQL WASM engine. Never reads .env.local or opens a network connection.
export async function localDatabase(includeV2 = true) {
  const engine = new PGlite();
  await engine.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  for (const name of readdirSync("supabase/migrations").sort()) {
    if (!includeV2 && name.startsWith("20261023")) continue;
    await engine.exec(readFileSync(`supabase/migrations/${name}`, "utf8"));
  }
  const client = {
    async query(sql: string, values?: unknown[]) {
      const result = await engine.query(sql, values);
      return { rows: result.rows, rowCount: result.fields.length ? result.rows.length : result.affectedRows };
    },
  } as unknown as DbClient;
  return { engine, client };
}
