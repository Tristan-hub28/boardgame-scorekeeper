import type { ErrorBody } from "../../contracts/api";
import { CloudError } from "./errors";

export class JsonHttpClient {
  constructor(private readonly fetcher: typeof fetch, private readonly onUnauthorized: () => void) {}

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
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
      if (response.status === 401) this.onUnauthorized();
      throw new CloudError(response.status, error?.error ?? "SERVER_ERROR",
        error?.message ?? "服务器暂时不可用，请稍后重试。");
    }
    return data as T;
  }

}
