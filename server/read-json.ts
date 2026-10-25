import { ApiError } from "./errors";

// Preserve legacy JSON parsing errors and per-route limits.
export async function readJsonRequest(request: Request, limit: number): Promise<unknown> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new ApiError(415,"需要 JSON 请求","UNSUPPORTED_MEDIA_TYPE");
  if (Number(request.headers.get("content-length")) > limit) throw new ApiError(413,"请求过大","PAYLOAD_TOO_LARGE");
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400,"缺少导入内容");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); throw new ApiError(413,"请求过大","PAYLOAD_TOO_LARGE"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder("utf-8",{ fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new ApiError(400,"文件不是有效的 UTF-8 JSON","INVALID_BACKUP_JSON"); }
}
