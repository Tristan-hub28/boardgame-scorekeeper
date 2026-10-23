import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ApiError } from "./commands";
import type { DbClient } from "./database";
import type { Session } from "./auth";
import { loadBackup } from "./backup";
import { writeImport } from "./import-database";
import { canonical, checkBackup, isUuid, object, parseBackup, same, type Backup } from "../src/data/backup";
import { buildImportPlan, flattenBackup, type ImportChoices, type ImportPreview } from "../src/domain/import-plan";

export interface ImportRequest { backup: unknown; choices: ImportChoices; expectedRevision: number; }
export interface CommitImportRequest extends ImportRequest { requestId: string; token: string; }
export interface PreparedImport { preview: ImportPreview; backup: Backup; token: string; expiresAt: string; }
export interface ImportReport {
  requestId: string; revision: number; committedAt: string; replayed?: boolean;
  counts: ImportPreview["counts"]; changes: ImportPreview["changes"];
  items: { key: string; label: string; status: string; decision: string }[];
}
const hash = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");
const backupHash = (b: Backup) => hash({ data: b.data, references: b.references, sourceInstanceId: b.sourceInstanceId });
const sessionHash = (s: Session) => hash(s.token);
function signature(payload: string): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret || !/^[0-9a-f]{64,}$/i.test(secret) || secret.length % 2) throw new Error("AUTH_SECRET is invalid");
  return createHmac("sha256", Buffer.from(secret,"hex")).update(`backup-import-v1:${payload}`).digest("hex");
}
interface Confirmation {
  v: 1; revision: number; sourceHash: string; choicesHash: string; planHash: string;
  beforeHash: string; sessionHash: string; instanceId: string | null; at: string; expiresAt: string;
}
const sign = (c: Confirmation) => { const raw = Buffer.from(JSON.stringify(c)).toString("base64url"); return `${raw}.${signature(raw)}`; };
function verify(token: unknown, session: Session): Confirmation {
  if (typeof token !== "string" || token.length > 8192) throw new ApiError(400,"请重新生成最终预览","INVALID_IMPORT_TOKEN");
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[0-9a-f]{64}$/.test(parts[1]) || !timingSafeEqual(Buffer.from(parts[1],"hex"),Buffer.from(signature(parts[0]),"hex"))) throw new ApiError(400,"确认凭据无效，请重新预览","INVALID_IMPORT_TOKEN");
  let c: Confirmation;
  try { c = JSON.parse(Buffer.from(parts[0],"base64url").toString("utf8")); } catch { throw new ApiError(400,"确认凭据无效","INVALID_IMPORT_TOKEN"); }
  if (c.v !== 1 || c.sessionHash !== sessionHash(session)) throw new ApiError(403,"确认凭据不属于当前登录会话","INVALID_IMPORT_TOKEN");
  return c;
}
function request(raw: unknown, commit = false): ImportRequest | CommitImportRequest {
  const r = object(raw,"导入请求",["backup","choices","expectedRevision",...(commit ? ["requestId","token"] : [])]);
  checkBackup(Number.isSafeInteger(r.expectedRevision) && (r.expectedRevision as number) >= 0, "导入请求", "云端版本无效");
  checkBackup(r.choices && typeof r.choices === "object" && !Array.isArray(r.choices), "导入请求", "缺少冲突处理选择");
  if (commit) checkBackup(isUuid(r.requestId) && typeof r.token === "string", "导入请求", "请求 ID 或确认凭据无效");
  return r as unknown as ImportRequest;
}
function assertRevision(expected: number, actual: number) {
  if (expected !== actual) throw new ApiError(409,"预览期间云端数据已改变，请重新预览并下载最新备份","STALE_VERSION");
}
export async function previewImport(client: DbClient, raw: unknown): Promise<ImportPreview> {
  const input = request(raw), source = parseBackup(input.backup), cloud = await loadBackup(client);
  assertRevision(input.expectedRevision,cloud.data.revision);
  return buildImportPlan(cloud,source,input.choices).preview;
}
export async function prepareImport(client: DbClient, raw: unknown, session: Session): Promise<PreparedImport> {
  const input = request(raw), source = parseBackup(input.backup), cloud = await loadBackup(client);
  assertRevision(input.expectedRevision,cloud.data.revision);
  const at = new Date().toISOString(), expiresAt = new Date(Date.now()+15*60*1000).toISOString();
  const plan = buildImportPlan(cloud,source,input.choices,at);
  if (plan.preview.blockers.length) throw new ApiError(400,plan.preview.blockers[0],"IMPORT_BLOCKED");
  const token = sign({ v: 1, revision: cloud.data.revision, sourceHash: backupHash(source), choicesHash: hash(input.choices),
    planHash: hash(plan.preview), beforeHash: backupHash(cloud), sessionHash: sessionHash(session), instanceId: cloud.sourceInstanceId, at, expiresAt });
  return { preview: plan.preview, backup: cloud, token, expiresAt };
}
// Owns no COMMIT: the authenticated HTTP handler wraps this whole function in one transaction.
export async function commitImport(client: DbClient, raw: unknown, session: Session): Promise<ImportReport> {
  const input = request(raw,true) as CommitImportRequest;
  const c = verify(input.token,session), source = parseBackup(input.backup);
  const requestHash = hash(input);
  await client.query("set local lock_timeout = '3s'");
  await client.query("set local statement_timeout = '15s'");
  const locked = await client.query("select revision from public.scorekeeper_state where id=true for update");
  const existing = await client.query("select request_hash,session_hash,result_data from public.import_batches where request_id=$1",[input.requestId]);
  if (existing.rows.length) {
    if (existing.rows[0].request_hash !== requestHash || existing.rows[0].session_hash !== sessionHash(session)) throw new ApiError(409,"请求 ID 已被用于另一项导入","REQUEST_ID_REUSED");
    return { ...existing.rows[0].result_data, replayed: true };
  }
  if ((await client.query("select request_id from public.write_requests where request_id=$1",[input.requestId])).rows.length) throw new ApiError(409,"请求 ID 已被用于其他操作","REQUEST_ID_REUSED");
  if (Date.parse(c.expiresAt) <= Date.now()) throw new ApiError(409,"最终预览已过期，请重新预览并备份","IMPORT_EXPIRED");
  assertRevision(input.expectedRevision,Number(locked.rows[0].revision));
  if (c.revision !== input.expectedRevision || c.sourceHash !== backupHash(source) || c.choicesHash !== hash(input.choices)) throw new ApiError(400,"文件或处理选择已改变，请重新预览","IMPORT_CHANGED");
  const before = await loadBackup(client);
  if (c.instanceId !== before.sourceInstanceId || c.beforeHash !== backupHash(before)) throw new ApiError(409,"云端快照已改变，请重新预览","STALE_VERSION");
  const plan = buildImportPlan(before,source,input.choices,c.at);
  if (plan.preview.blockers.length || c.planHash !== hash(plan.preview)) throw new ApiError(409,"最终变更计划已改变，请重新预览","IMPORT_CHANGED");
  await writeImport(client,before,plan.after);
  // The persisted graph, including revocations and history, must match the preview.
  const persisted = await loadBackup(client);
  if (!same(persisted.data,plan.after.data) || !same(persisted.references,plan.after.references)) throw new Error("Import persisted graph differs from plan");
  const revision = before.data.revision + (plan.changedKeys.length ? 1 : 0);
  const report: ImportReport = { requestId: input.requestId, revision, committedAt: new Date().toISOString(),
    counts: plan.preview.counts, changes: plan.preview.changes,
    items: plan.preview.items.map(i => ({ key: i.key, label: i.label, status: i.status, decision: i.choice })) };
  await client.query(`insert into public.import_batches(request_id,request_hash,source_hash,session_hash,expected_revision,committed_revision,result_data)
    values($1,$2,$3,$4,$5,$6,$7)`,[input.requestId,requestHash,c.sourceHash,sessionHash(session),before.data.revision,revision,report]);
  const oldEntries = flattenBackup(before), sourceEntries = flattenBackup(source);
  const audits = plan.preview.items.map(item => ({ item_key: item.key, kind: item.kind, decision: item.choice, classification: item.status,
    before_data: oldEntries.get(item.key)?.value ?? null, source_data: sourceEntries.get(item.key)!.value, after_data: plan.entries.get(item.key)?.value ?? null }));
  await client.query(`insert into public.import_items(request_id,item_key,kind,decision,classification,before_data,source_data,after_data)
    select $1,x.item_key,x.kind,x.decision,x.classification,x.before_data,x.source_data,x.after_data
    from jsonb_to_recordset($2::jsonb) as x(item_key text,kind text,decision text,classification text,before_data jsonb,source_data jsonb,after_data jsonb)`,[input.requestId,JSON.stringify(audits)]);
  if (revision !== before.data.revision) await client.query("update public.scorekeeper_state set revision=$1,updated_at=now() where id=true",[revision]);
  return report;
}
export async function importResult(client: DbClient, id: string, session: Session): Promise<ImportReport | null> {
  checkBackup(isUuid(id),"requestId","请求 ID 无效");
  const rows = await client.query("select result_data from public.import_batches where request_id=$1 and session_hash=$2",[id,sessionHash(session)]);
  return rows.rows[0]?.result_data ?? null;
}
