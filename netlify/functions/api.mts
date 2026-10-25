import { routeApi } from "../../server/router";

// Netlify supplies this field from its request context, not from client headers.
interface NetlifyContext { ip?: string; }

export const config = { path: ["/api", "/api/*"] };

export default function handler(request: Request, context: NetlifyContext): Promise<Response> {
  return routeApi(request, { clientIp: context.ip });
}
