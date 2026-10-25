import { test } from "node:test";
import assert from "node:assert/strict";
import { readJsonRequest } from "../server/read-json";
import { readImportRequest } from "../server/import-http";
import { ApiError } from "../server/errors";
import { ApiError as LegacyApiError } from "../server/commands";
import { CloudError } from "../src/shared/api/errors";
import { CloudError as LegacyCloudError } from "../src/data/storage";
import { BackupError } from "../src/shared/validation";
import { BackupError as LegacyBackupError } from "../src/data/backup";
import { handleError } from "../server/http";

test("兼容入口共享错误类身份；服务端错误状态、正文和响应头不变", async () => {
  assert.equal(ApiError, LegacyApiError);
  assert.equal(CloudError, LegacyCloudError);
  assert.equal(BackupError, LegacyBackupError);
  const result = handleError(new ApiError(409, "请刷新", "STALE_VERSION"));
  assert.equal(result.status, 409);
  assert.equal(await result.text(), '{"error":"STALE_VERSION","message":"请刷新"}');
  assert.equal(result.headers.get("Cache-Control"), "no-store");
  assert.equal(result.headers.get("Content-Type"), "application/json; charset=utf-8");
  assert.equal(result.headers.get("X-Content-Type-Options"), "nosniff");
});

test("共享 JSON 读取器保留导入与房间的原有错误语义和独立大小限制", async () => {
  const make = (body: string, headers = { "Content-Type": "application/json" }) =>
    new Request("https://example.test", { method: "POST", headers, body });
  const body = JSON.stringify({ roomId: "x" });
  assert.deepEqual(await readJsonRequest(make(body), 16 * 1024), { roomId: "x" });
  assert.deepEqual(await readImportRequest(make(body)), { roomId: "x" });
  const cases: [Request, number, string][] = [
    [make(body, { "Content-Type": "text/plain" }), 415, "UNSUPPORTED_MEDIA_TYPE"],
    [make("{"), 400, "INVALID_BACKUP_JSON"],
    [make(" ".repeat(16 * 1024 + 1)), 413, "PAYLOAD_TOO_LARGE"],
    [new Request("https://example.test", { method: "POST", headers: { "Content-Type": "application/json" } }), 400, "BAD_REQUEST"],
  ];
  for (const [request, status, code] of cases) {
    await assert.rejects(() => readJsonRequest(request, 16 * 1024),
      (e: unknown) => e instanceof ApiError && e.status === status && e.code === code);
  }
  const larger = JSON.stringify({ value: "x".repeat(17 * 1024) });
  assert.deepEqual(await readImportRequest(make(larger)), JSON.parse(larger));
  await assert.rejects(() => readJsonRequest(make(larger), 16 * 1024),
    (e: unknown) => e instanceof ApiError && e.status === 413);
});
