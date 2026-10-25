import { readJsonRequest } from "./read-json";
import { assertCsrf, requireSession } from "./auth";
import { ApiError } from "./errors";
import { transaction } from "./database";
import { handleError } from "./http";
import { commitImport, importResult, prepareImport, previewImport } from "./import-service";
import { BACKUP_LIMITS, BackupError } from "../src/modules/data-management/backup";

export const IMPORT_REQUEST_LIMIT = BACKUP_LIMITS.bytes + 512*1024;
export function readImportRequest(request: Request, limit = IMPORT_REQUEST_LIMIT): Promise<unknown> {
  return readJsonRequest(request, limit);
}
export function importHandler(kind: "preview" | "prepare" | "commit" | "result") {
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method !== (kind === "result" ? "GET" : "POST")) throw new ApiError(405,"请求方式无效","METHOD_NOT_ALLOWED");
      const session = await requireSession(request);
      if (kind !== "result") assertCsrf(request,session);
      const input = kind === "result" ? null : await readImportRequest(request);
      const result = await transaction(async client => {
        if (kind !== "commit") await client.query("set transaction isolation level repeatable read");
        const currentSession = await requireSession(request,client);
        if (kind === "result") return { report: await importResult(client,new URL(request.url).searchParams.get("requestId") ?? "",currentSession) };
        if (kind === "preview") return previewImport(client,input);
        if (kind === "prepare") return prepareImport(client,input,currentSession);
        return commitImport(client,input,currentSession);
      });
      return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    } catch (e) {
      return handleError(e instanceof BackupError ? new ApiError(400,e.message,"INVALID_BACKUP") : e);
    }
  };
}
