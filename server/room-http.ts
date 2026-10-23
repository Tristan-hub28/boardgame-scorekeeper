import { assertCsrf, requireSession } from "./auth";
import { ApiError } from "./commands";
import { transaction } from "./database";
import { handleError } from "./http";
import { BackupError, object } from "../src/data/backup";
import { deleteRoom, previewRoomDelete, roomDeleteResult } from "./room-management";
import { readImportRequest } from "./import-http";

export function roomDeleteHandler(kind: "preview" | "commit" | "result") {
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method !== (kind === "result" ? "GET" : "POST")) throw new ApiError(405,"请求方式无效");
      const session = await requireSession(request);
      if (kind !== "result") assertCsrf(request,session);
      const input = kind === "result" ? null : await readImportRequest(request,16*1024);
      const result = await transaction(async client => {
        if (kind !== "commit") await client.query("set transaction isolation level repeatable read");
        const current = await requireSession(request,client);
        if (kind !== "result") assertCsrf(request,current);
        if (kind === "result") return { report: await roomDeleteResult(client,new URL(request.url).searchParams.get("requestId") ?? "",current) };
        if (kind === "commit") return deleteRoom(client,input,current);
        const data = object(input,"删除预览",["roomId"]);
        return previewRoomDelete(client,data.roomId as string,current);
      });
      return new Response(JSON.stringify(result),{ headers: { "Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff" } });
    } catch (e) { return handleError(e instanceof BackupError ? new ApiError(400,e.message) : e); }
  };
}
