import { createHash } from "node:crypto";
import { assertCsrf, requireSession } from "./auth";
import { ApiError } from "./errors";
import { handleError } from "./http";
import { readJsonRequest } from "./read-json";
import { transaction, setRepeatableRead } from "./postgres/transaction";
import { loadFullBackup } from "./full-backup";
import { commitFullRestore, parseFullBackup, prepareFullRestore, previewFullRestore, validateFullRestorePlan } from "./full-restore";
import { isUuid } from "../src/shared/validation";

export function fullRestoreHandler(kind: "preview" | "prepare" | "commit" | "result") {
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method !== (kind === "result" ? "GET" : "POST"))
        throw new ApiError(405, "请求方式无效", "METHOD_NOT_ALLOWED");
      const session = await requireSession(request);
      if (kind !== "result") assertCsrf(request, session);
      const body = kind === "result" ? null : await readJsonRequest(request, 65 * 1024 * 1024);
      const input = body as Record<string, unknown> | null;
      if (kind !== "result" && (!input || !["merge", "overwrite"].includes(String(input.mode))))
        throw new ApiError(400, "恢复模式无效", "INVALID_RESTORE_MODE");
      const result = await transaction(async client => {
        if (kind !== "commit") await setRepeatableRead(client);
        const currentSession = await requireSession(request, client);
        if (kind === "result") {
          const requestId = new URL(request.url).searchParams.get("requestId");
          if (!isUuid(requestId)) throw new ApiError(400, "请求 ID 无效", "INVALID_REQUEST_ID");
          const rows = await client.query("select result_data from public.full_restore_batches where request_id=$1 and session_hash=$2",
            [requestId, createHash("sha256").update(currentSession.token).digest("hex")]);
          return { report: rows.rows[0]?.result_data ?? null };
        }
        const mode = input!.mode as "merge" | "overwrite";
        if (kind === "preview") return previewFullRestore(client, input!.backup, mode);
        if (kind === "prepare") {
          const backup = parseFullBackup(input!.backup);
          const preview = await previewFullRestore(client, backup, mode);
          const prepared = prepareFullRestore(preview, backup, currentSession);
          await validateFullRestorePlan(client, backup, mode, currentSession);
          return { ...prepared, before: mode === "overwrite" ? await loadFullBackup(client) : undefined };
        }
        return commitFullRestore(client, input!.backup, mode, input!.token, String(input!.requestId), currentSession);
      });
      return new Response(JSON.stringify(result), { headers: {
        "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      } });
    } catch (error) { return handleError(error); }
  };
}
