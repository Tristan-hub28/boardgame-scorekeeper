// The historical BackupError name is retained for instanceof and message compatibility.
export class BackupError extends Error {
  constructor(public path: string, message: string) { super(`${path}：${message}`); }
}
export const checkBackup = (ok: unknown, path: string, message: string): void => {
  if (!ok) throw new BackupError(path, message);
};
export const isUuid = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([,v]) => v !== undefined)
    .sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
export function object(value: unknown, path: string, fields: string[]): Record<string, unknown> {
  checkBackup(value && typeof value === "object" && !Array.isArray(value), path, "应为对象");
  const result = value as Record<string, unknown>;
  for (const key of Object.keys(result)) checkBackup(fields.includes(key), `${path}.${key}`, "不支持的字段");
  return result;
}
