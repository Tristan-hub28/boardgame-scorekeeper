import type { Database } from "../domain/types";
import { validateDatabase } from "./validation";

export class CloudError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) { super(message); }
}

type Session = { authenticated: true; csrfToken: string; expiresAt: string };
type CommandResult = { revision: number; entityId?: string; replayed?: boolean };
type ErrorBody = { error?: string; message?: string };

export class CloudStore {
  private csrfToken: string | null = null;
  constructor(private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(path, {
        ...init,
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch {
      throw new CloudError(0, "NETWORK_ERROR", "网络连接中断，请检查网络后重试。"); }
    let data: unknown;
    try { data = await response.json(); }
    catch { throw new CloudError(response.status, "BAD_RESPONSE", "服务器响应无效，请稍后重试。"); }
    if (!response.ok) {
      const error = data as ErrorBody;
      if (response.status === 401) this.csrfToken = null;
      throw new CloudError(response.status, error?.error ?? "SERVER_ERROR",
        error?.message ?? "服务器暂时不可用，请稍后重试。");
    }
    return data as T;
  }

  async session(): Promise<Session> {
    const session = await this.request<Session>("/api/auth/session");
    this.csrfToken = session.csrfToken;
    return session;
  }

  async login(password: string): Promise<Session> {
    const session = await this.request<Session>("/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    this.csrfToken = session.csrfToken;
    return session;
  }

  async logout(): Promise<void> {
    await this.request("/api/auth/logout", {
      method: "POST", headers: this.writeHeaders(), body: "{}",
    });
    this.csrfToken = null;
  }

  async load(): Promise<Database> {
    const db = await this.request<Database>("/api/data");
    try { validateDatabase(db); }
    catch { throw new CloudError(500, "BAD_DATA", "云端数据校验失败，请稍后重试。"); }
    return db;
  }

  async command(action: string, payload: Record<string, unknown>,
    expectedRevision: number, requestId: string): Promise<CommandResult> {
    return this.request<CommandResult>("/api/command", {
      method: "POST", headers: this.writeHeaders(),
      body: JSON.stringify({ requestId, expectedRevision, action, payload }),
    });
  }

  async exportData(): Promise<string> {
    const db = await this.request<Database>("/api/export");
    try { validateDatabase(db); }
    catch { throw new CloudError(500, "BAD_DATA", "导出数据校验失败，请稍后重试。"); }
    return JSON.stringify(db);
  }

  private writeHeaders(): HeadersInit {
    if (!this.csrfToken) throw new CloudError(401, "UNAUTHORIZED", "登录已过期，请重新验证。");
    return { "Content-Type": "application/json", "X-CSRF-Token": this.csrfToken };
  }
}
