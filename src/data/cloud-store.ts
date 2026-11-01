import type { Database } from "../domain/types";
import type { ApplicationApi } from "../contracts/client";
import type { Session, CommandResult, CommandRequest, LoginRequest } from "../contracts/api";
import type { ImportChoices, ImportPreview, CommitImportRequest, ImportReport, PreparedImport } from "../contracts/import";
import type { DeleteRoomInput, DeleteRoomPreview, DeleteRoomReport } from "../contracts/rooms";
import type { GoujiData } from "../games/gouji/model";
import type { GuandanData } from "../games/guandan/model";
import type { DoudizhuData } from "../games/doudizhu/model";
import type { GoujiBackup } from "../games/gouji/backup";
import { validateDatabase } from "./validation";
import { parseBackup } from "../modules/data-management/backup";
import { CloudError } from "../shared/api/errors";
import { JsonHttpClient } from "../shared/api/http";

// Application wire adapter: validates legacy snapshots and owns cookie/CSRF session state.
export class CloudStore implements ApplicationApi {
  private csrfToken: string | null = null;
  private readonly http: JsonHttpClient;
  constructor(fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {
    this.http = new JsonHttpClient(fetcher, () => { this.csrfToken = null; });
  }

  async session(): Promise<Session> {
    const session = await this.http.request<Session>("/api/auth/session");
    this.csrfToken = session.csrfToken;
    return session;
  }

  async login(password: string): Promise<Session> {
    const session = await this.http.request<Session>("/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password } satisfies LoginRequest),
    });
    this.csrfToken = session.csrfToken;
    return session;
  }

  async logout(): Promise<void> {
    await this.http.request("/api/auth/logout", {
      method: "POST", headers: this.writeHeaders(), body: "{}",
    });
    this.csrfToken = null;
  }

  async load(): Promise<Database> {
    const db = await this.http.request<Database>("/api/data");
    try { validateDatabase(db); }
    catch { throw new CloudError(500, "BAD_DATA", "云端数据校验失败，请稍后重试。"); }
    return db;
  }

  async loadGouji(): Promise<GoujiData> {
    return this.http.request<GoujiData>("/api/gouji/data");
  }

  async loadGuandan(): Promise<GuandanData> {
    return this.http.request<GuandanData>("/api/guandan/data");
  }
  async loadDoudizhu(): Promise<DoudizhuData> {
    return this.http.request<DoudizhuData>("/api/doudizhu/data");
  }

  async importGouji(backup: GoujiBackup, expectedRevision: number, requestId: string): Promise<CommandResult> {
    return this.http.request<CommandResult>("/api/gouji/import", {
      method: "POST", headers: this.writeHeaders(),
      body: JSON.stringify({ backup, expectedRevision, requestId }),
    });
  }

  async command(action: string, payload: Record<string, unknown>,
    expectedRevision: number, requestId: string): Promise<CommandResult> {
    return this.http.request<CommandResult>("/api/command", {
      method: "POST", headers: this.writeHeaders(),
      body: JSON.stringify({ requestId, expectedRevision, action, payload } satisfies CommandRequest),
    });
  }

  async exportData(): Promise<string> {
    const db = await this.http.request<unknown>("/api/export");
    try { parseBackup(db, false); }
    catch { throw new CloudError(500, "BAD_DATA", "导出数据校验失败，请稍后重试。"); }
    return JSON.stringify(db);
  }

  async exportFullData(): Promise<string> {
    const backup = await this.http.request<unknown>("/api/backup/full");
    if (!backup || typeof backup !== "object" || (backup as { format?: string }).format !== "tongzhuo-full-backup")
      throw new CloudError(500, "BAD_DATA", "完整备份格式无效，请稍后重试。");
    return JSON.stringify(backup);
  }

  async previewFullRestore(backup: unknown, mode: "merge" | "overwrite") {
    return this.http.request<import("../modules/data-management/full-backup").FullRestorePreview>("/api/backup/full/preview",
      { method: "POST", headers: this.writeHeaders(), body: JSON.stringify({ backup, mode }) });
  }
  async prepareFullRestore(backup: unknown, mode: "merge" | "overwrite") {
    return this.http.request<import("../modules/data-management/full-backup").FullRestorePrepared>("/api/backup/full/prepare",
      { method: "POST", headers: this.writeHeaders(), body: JSON.stringify({ backup, mode }) });
  }
  async commitFullRestore(backup: unknown, mode: "merge" | "overwrite", token: string, requestId: string) {
    return this.http.request<import("../modules/data-management/full-backup").FullRestoreReport>("/api/backup/full/commit",
      { method: "POST", headers: this.writeHeaders(), body: JSON.stringify({ backup, mode, token, requestId }) });
  }
  async fullRestoreResult(requestId: string) {
    return this.http.request<{ report: import("../modules/data-management/full-backup").FullRestoreReport | null }>(
      `/api/backup/full/result?requestId=${encodeURIComponent(requestId)}`);
  }

  async previewRoomDelete(roomId: string): Promise<DeleteRoomPreview> {
    return this.http.request("/api/rooms/delete/preview",{ method:"POST",headers:this.writeHeaders(),body:JSON.stringify({ roomId }) });
  }
  async deleteRoom(input: DeleteRoomInput): Promise<DeleteRoomReport> {
    return this.http.request("/api/rooms/delete/commit",{ method:"POST",headers:this.writeHeaders(),body:JSON.stringify(input) });
  }
  async roomDeleteResult(requestId: string): Promise<{ report: DeleteRoomReport | null }> {
    return this.http.request(`/api/rooms/delete/result?requestId=${encodeURIComponent(requestId)}`);
  }

  async previewImport(backup: unknown, choices: ImportChoices, expectedRevision: number): Promise<ImportPreview> {
    return this.http.request("/api/import/preview", { method: "POST", headers: this.writeHeaders(), body: JSON.stringify({ backup, choices, expectedRevision }) });
  }
  async prepareImport(backup: unknown, choices: ImportChoices, expectedRevision: number): Promise<PreparedImport> {
    return this.http.request("/api/import/prepare", { method: "POST", headers: this.writeHeaders(), body: JSON.stringify({ backup, choices, expectedRevision }) });
  }
  async commitImport(input: CommitImportRequest): Promise<ImportReport> {
    return this.http.request("/api/import/commit", { method: "POST", headers: this.writeHeaders(), body: JSON.stringify(input) });
  }
  async importResult(requestId: string): Promise<{ report: ImportReport | null }> {
    return this.http.request(`/api/import/result?requestId=${encodeURIComponent(requestId)}`);
  }

  private writeHeaders(): HeadersInit {
    if (!this.csrfToken) throw new CloudError(401, "UNAUTHORIZED", "登录已过期，请重新验证。");
    return { "Content-Type": "application/json", "X-CSRF-Token": this.csrfToken };
  }
}
