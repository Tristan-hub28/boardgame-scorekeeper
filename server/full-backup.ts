import { createHash } from "node:crypto";
import { requireSession } from "./auth";
import { ApiError } from "./errors";
import { handleError } from "./http";
import { transaction } from "./postgres/transaction";
import { loadBackup } from "./postgres/backup";
import { loadGoujiData } from "./gouji-service";
import { loadGuandanData } from "./guandan-service";
import { loadDoudizhuData } from "./doudizhu-service";
import { fullBackupCounts, type FullBackup, type FullBackupData } from "../src/modules/data-management/full-backup";
import { loadRawBackup } from "./full-backup-tables";

export async function loadFullBackup(client: Parameters<typeof loadBackup>[0]): Promise<FullBackup> {
  const data: FullBackupData = { baohuang: await loadBackup(client), gouji: await loadGoujiData(client),
    guandan: await loadGuandanData(client), doudizhu: await loadDoudizhuData(client) };
  const migrations = await client.query("select version from supabase_migrations.schema_migrations order by version");
  const raw = await loadRawBackup(client);
  return { format: "tongzhuo-full-backup", formatVersion: 1, appVersion: "1.7.0",
    createdAt: new Date().toISOString(), schemaVersions: migrations.rows.map(row => row.version),
    counts: fullBackupCounts(data), sha256: createHash("sha256").update(JSON.stringify({ data, raw })).digest("hex"), data, raw };
}
export async function handleFullBackupExport(request: Request): Promise<Response> {
  try {
    if (request.method !== "GET") throw new ApiError(405, "请求方式无效", "METHOD_NOT_ALLOWED");
    await requireSession(request);
    const backup = await transaction(async client => {
      await requireSession(request, client, false);
      return loadFullBackup(client);
    }, true);
    return new Response(JSON.stringify(backup), { headers: {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff", "Content-Disposition": "attachment",
    } });
  } catch (error) { return handleError(error); }
}
