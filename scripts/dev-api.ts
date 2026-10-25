import { createServer } from "node:http";
import { hasApiRoute, routeApi } from "../server/router";
import { IMPORT_REQUEST_LIMIT } from "../server/import-http";
import { appOrigin } from "../server/config";

const server = createServer(async (incoming, outgoing) => {
  try {
    const origin = appOrigin();
    const url = new URL(incoming.url ?? "/", origin);
    if (!hasApiRoute(url.pathname)) { outgoing.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of incoming) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += data.length;
      if (size > (url.pathname.startsWith("/api/import/") ? IMPORT_REQUEST_LIMIT : 70_000)) { outgoing.writeHead(413).end(); return; }
      chunks.push(data);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
      else if (value !== undefined) headers.set(name, value);
    }
    const method = incoming.method ?? "GET";
    const request = new Request(url, { method, headers,
      ...(method !== "GET" && method !== "HEAD" ? { body: Buffer.concat(chunks) } : {}),
    });
    const response = await routeApi(request);
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, name) => { responseHeaders[name] = value; });
    outgoing.writeHead(response.status, responseHeaders);
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500, { "Content-Type": "application/json" });
    outgoing.end(JSON.stringify({ error: "SERVER_ERROR", message: "本地 API 暂时不可用" }));
  }
});
server.listen(8787, "127.0.0.1", () => process.stdout.write("Local API ready on 127.0.0.1:8787\n"));
