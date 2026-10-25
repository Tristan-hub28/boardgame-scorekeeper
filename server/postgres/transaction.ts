import { getPool, type DbClient } from "./pool";

export async function transaction<T>(work: (client: DbClient) => Promise<T>, readOnly = false): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* connection is already broken */ }
    throw error;
  } finally {
    client.release();
  }
}

export async function setRepeatableRead(client: DbClient): Promise<void> {
  await client.query("set transaction isolation level repeatable read");
}

export async function setDestructiveWriteLimits(client: DbClient): Promise<void> {
  await client.query("set local lock_timeout = '3s'");
  await client.query("set local statement_timeout = '15s'");
}
