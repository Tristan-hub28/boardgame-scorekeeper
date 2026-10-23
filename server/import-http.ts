import { assertCsrf, requireSession } from "./auth";
import { ApiError } from "./commands";
import { transaction } from "./database";
import { handleError } from "./http";
import { commitImport, importResult, prepareImport, previewImport } from "./import-service";
import { BACKUP_LIMITS, BackupError } from "../src/data/backup";

export const IMPORT_REQUEST_LIMIT = BACKUP_LIMITS.bytes + 512*1024;
export async function readImportRequest(request: Request): Promise<unknown> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new ApiError(415,"需要 JSON 请求","UNSUPPORTED_MEDIA_TYPE");
  if (Number(request.headers.get("content-length")) > IMPORT_REQUEST_LIMIT) throw new ApiError(413,"导入请求过大","PAYLOAD_TOO_LARGE");
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400,"缺少导入内容");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.length;
      if (size > IMPORT_REQUEST_LIMIT) { await reader.cancel(); throw new ApiError(413,"导入请求过大","PAYLOAD_TOO_LARGE"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder("utf-8",{ fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new ApiError(400,"文件不是有效的 UTF-8 JSON","INVALID_BACKUP_JSON"); }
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
