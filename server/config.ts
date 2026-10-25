import { readFileSync } from "node:fs";
import type pg from "pg";

// Read lazily: tests and local entrypoints set their environment after import.
export function databaseOptions(): pg.PoolConfig {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not configured");
  let url: URL;
  try { url = new URL(connectionString); }
  catch { throw new Error("DATABASE_URL is invalid"); }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:")
    throw new Error("DATABASE_URL must be a PostgreSQL URL");
  const ca = process.env.DATABASE_CA_CERT_PATH
    ? readFileSync(process.env.DATABASE_CA_CERT_PATH, "utf8")
    : process.env.DATABASE_CA_CERT?.replace(/\\n/g, "\n");
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    max: 1,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    ssl: { rejectUnauthorized: true, servername: url.hostname, ...(ca ? { ca } : {}) },
  };
}

export const rawAuthSecret = (): string | undefined => process.env.AUTH_SECRET;
export function appOrigin(): string {
  const origin = process.env.APP_ORIGIN;
  if (!origin) throw new Error("APP_ORIGIN is not configured");
  return origin;
}
export function accessPasswordHash(): string {
  const encoded = process.env.ACCESS_PASSWORD_HASH;
  if (!encoded) throw new Error("ACCESS_PASSWORD_HASH is not configured");
  return encoded;
}
