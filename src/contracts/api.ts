// Wire shapes only. Runtime validation remains at the HTTP and data boundaries.
export type Session = { authenticated: true; csrfToken: string; expiresAt: string };
export type LoginRequest = { password: string };
export type LogoutResponse = { authenticated: false };
export interface Command { action: string; payload: Record<string, unknown>; }
export interface CommandRequest extends Command { requestId: string; expectedRevision: number; }
export type CommandResult = { revision: number; entityId?: string; replayed?: boolean };
export type ErrorBody = { error?: string; message?: string };
