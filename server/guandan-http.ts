import { requireSession } from "./auth";
import { transaction } from "./postgres/transaction";
import { loadGuandanData } from "./guandan-service";
import { ApiError } from "./errors";
import { handleError } from "./http";

export async function handleGuandanData(request: Request): Promise<Response> {
  try {
    if (request.method !== "GET") throw new ApiError(405, "请求方式无效", "METHOD_NOT_ALLOWED");
    await requireSession(request);
    const data = await transaction(loadGuandanData, true);
    return new Response(JSON.stringify(data), { headers: {
      "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) { return handleError(error); }
}
