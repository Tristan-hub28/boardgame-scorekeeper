import { assertCsrf, requireSession } from "./auth";
import { transaction } from "./postgres/transaction";
import { loadGoujiData } from "./gouji-service";
import { ApiError } from "./errors";
import { handleError } from "./http";
import { executeCommand } from "./write-service";
import { readJsonRequest } from "./read-json";

export async function handleGoujiData(request: Request): Promise<Response> {
  try {
    if (request.method !== "GET") throw new ApiError(405, "请求方式无效", "METHOD_NOT_ALLOWED");
    await requireSession(request);
    const data = await transaction(loadGoujiData, true);
    return new Response(JSON.stringify(data), { headers: {
      "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) { return handleError(error); }
}

export async function handleGoujiImport(request: Request): Promise<Response> {
  try {
    if (request.method !== "POST") throw new ApiError(405, "请求方式无效", "METHOD_NOT_ALLOWED");
    const session = await requireSession(request);
    assertCsrf(request, session);
    const body = await readJsonRequest(request, 2_000_000) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        typeof body.requestId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId) ||
        !Number.isSafeInteger(body.expectedRevision) || (body.expectedRevision as number) < 0)
      throw new ApiError(400, "够级导入请求无效");
    const result = await transaction(async client => {
      const current = await requireSession(request, client);
      assertCsrf(request, current);
      return executeCommand(client, { requestId: body.requestId as string,
        expectedRevision: body.expectedRevision as number,
        command: { action: "gouji.backup.import", payload: { backup: body.backup } } });
    });
    return new Response(JSON.stringify(result), { headers: {
      "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) { return handleError(error); }
}
