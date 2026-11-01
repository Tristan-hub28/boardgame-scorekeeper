import { useEffect, useRef, useState } from "react";
import { BACKUP_LIMITS, canonical, isUuid, parseBackup } from "./backup";
import { CloudError } from "../../shared/api/errors";
import type { DataManagementApi } from "../../contracts/client";
import { download } from "../../shared/browser/download";
import type { ImportChoice, ImportChoices, ImportItem, ImportPreview } from "../../contracts/import";
import type { CommitImportRequest, ImportReport, PreparedImport } from "../../contracts/import";
import { FullRestorePanel } from "./FullRestorePanel";

const kindNames = { player: "玩家", scheme: "积分方案", room: "房间", membership: "成员版本", config: "配置版本", round: "对局" };
const statusNames = { new: "新数据", duplicate: "完全重复", conflict: "内容冲突", suspected: "疑似重复" };
const choiceNames = { keep: "保留云端", replace: "使用备份恢复", skip: "暂时跳过", add: "新增", review: "待核对" };
const pendingKey = "tongzhuo.pending-import.v1";
function recoverPending(): CommitImportRequest | undefined {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    if (!raw || raw.length > BACKUP_LIMITS.bytes + 512*1024) return undefined;
    const input = JSON.parse(raw);
    if (!input || !isUuid(input.requestId) || typeof input.token !== "string" || input.token.length > 8192 ||
      !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || !input.choices ||
      typeof input.choices !== "object" || Array.isArray(input.choices)) return undefined;
    parseBackup(input.backup);
    return input;
  } catch { return undefined; }
}
function clearPending() { try { sessionStorage.removeItem(pendingKey); } catch { /* A committed result remains recoverable by request ID. */ } }
const display = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value,null,2);
function Difference({ item }: { item: ImportItem }) {
  return <details className="import-difference"><summary>查看云端与备份差异</summary>
    {item.differences.map((d,i) => <div className="import-diff-row" key={i}>
      <strong>{d.field}</strong><div><small>云端记录</small><pre>{display(d.cloud)}</pre></div><div><small>备份记录</small><pre>{display(d.backup)}</pre></div>
    </div>)}
    {item.moreDifferences > 0 && <p className="hint">另有 {item.moreDifferences} 处差异。请先核对原始备份；此项默认保留云端。</p>}
  </details>;
}
export function DataManagement({ api, onImported, onSessionExpired, onLock }: {
  api: DataManagementApi; onImported: () => Promise<unknown>; onSessionExpired: () => void; onLock: (locked: boolean) => void;
}) {
  const [fileName,setFileName] = useState("");
  const [backup,setBackup] = useState<unknown>();
  const [choices,setChoices] = useState<ImportChoices>({});
  const [preview,setPreview] = useState<ImportPreview>();
  const [prepared,setPrepared] = useState<PreparedImport>();
  const [report,setReport] = useState<ImportReport>();
  const [pending,setPending] = useState<CommitImportRequest | undefined>(recoverPending);
  const [busy,setBusy] = useState(false), [error,setError] = useState("");
  const [fullExportMessage,setFullExportMessage] = useState("");
  const [fullExportError,setFullExportError] = useState("");
  const [fullBusy,setFullBusy] = useState(false);
  const [downloaded,setDownloaded] = useState(false), [confirmed,setConfirmed] = useState(false);
  const [filter,setFilter] = useState("attention"), [page,setPage] = useState(0);
  const requestSequence = useRef(0), busyRef = useRef(false);
  useEffect(() => { onLock(busy || !!pending || fullBusy); return () => onLock(false); },[busy,pending,fullBusy,onLock]);
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => { if (pending || busy || fullBusy) { e.preventDefault(); } };
    window.addEventListener("beforeunload",guard); return () => window.removeEventListener("beforeunload",guard);
  },[pending,busy,fullBusy]);
  function failure(e: unknown) {
    if (e instanceof CloudError && e.status === 401) { onSessionExpired(); return; }
    setError((e as Error).message);
    if (e instanceof CloudError && e.status === 409) { setPrepared(undefined); setDownloaded(false); setConfirmed(false); }
  }
  async function run(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    try { await work(); } catch (e) { failure(e); } finally { busyRef.current = false; setBusy(false); }
  }
  async function exportAll() {
    if (busyRef.current || pending) return;
    busyRef.current = true; setBusy(true); setFullExportError("");
    setFullExportMessage("正在从云端读取全部房间和历史记录，请稍候…");
    try {
      const content = await api.exportFullData();
      const date = new Date();
      const stamp = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}-${String(date.getHours()).padStart(2,"0")}-${String(date.getMinutes()).padStart(2,"0")}`;
      const name = `boardgame-full-backup-${stamp}.json`;
      download(name, content);
      setFullExportMessage(`已向浏览器发送 ${name}，请查看浏览器下载列表并将文件另存到安全位置。`);
    } catch (e) {
      if (e instanceof CloudError && e.status === 401) onSessionExpired();
      setFullExportMessage("");
      setFullExportError((e as Error).message || "备份失败，请稍后重试。");
    } finally { busyRef.current = false; setBusy(false); }
  }
  function invalidate() { setPrepared(undefined); setDownloaded(false); setConfirmed(false); }
  async function chooseFile(file?: File) {
    if (!file || busyRef.current || pending) return;
    const seq = ++requestSequence.current;
    setFileName(file.name); setBackup(undefined); setPreview(undefined); setChoices({}); setReport(undefined); invalidate();
    await run(async () => {
      if (file.size > BACKUP_LIMITS.bytes) throw new Error("备份超过 2 MiB 上限，请使用较小的受支持备份。");
      let raw: unknown;
      try { raw = JSON.parse(new TextDecoder("utf-8",{ fatal: true }).decode(await file.arrayBuffer())); }
      catch { throw new Error("文件不是有效的 UTF-8 JSON；不会根据扩展名判断格式。"); }
      parseBackup(raw);
      if (seq !== requestSequence.current) return;
      setBackup(raw);
      const current = await api.load();
      setPreview(await api.previewImport(raw,{},current.revision));
    });
  }
  async function refreshPreview() {
    if (backup === undefined) return;
    invalidate();
    await run(async () => {
      const current = await api.load();
      setPreview(await api.previewImport(backup,choices,current.revision));
    });
  }
  async function finish(result: ImportReport) {
    clearPending();
    setReport(result); setPending(undefined); invalidate();
    try { if (await onImported() === false) throw new Error("refresh failed"); }
    catch { setError("导入已提交，但刷新失败；请刷新读取云端数据，不要再次创建导入请求。"); }
  }
  async function submit(input: CommitImportRequest) {
    await run(async () => {
      // Keep the exact request ID and payload across a tab reload after a lost response.
      // A storage failure blocks submission instead of losing the retry identity.
      try { sessionStorage.setItem(pendingKey,JSON.stringify(input)); }
      catch { throw new Error("当前浏览器无法保存导入重试信息，请释放本标签页存储空间后再确认。"); }
      setPending(input);
      try { await finish(await api.commitImport(input)); }
      catch (e) {
        if (e instanceof CloudError && e.status > 0 && e.status < 500) { clearPending(); setPending(undefined); }
        throw e;
      }
    });
  }
  const shown = preview?.items.filter(i => filter === "all" || (filter === "attention" ? ["conflict","suspected"].includes(i.status) : i.status === filter)) ?? [];
  const effectiveChoice = (i: ImportItem) => choices[i.key] ?? i.choice;
  const dirty = preview?.items.some(i => effectiveChoice(i) !== i.choice) ?? false;
  return <section className="data-management">
    <div className="page-heading"><div><div className="eyebrow">SETTINGS</div><h1>数据管理</h1><p>保留每一局，也能安全找回。</p></div></div>
    <section className="data-panel"><h2>备份全部数据</h2><p className="hint">按当前共享登录范围导出保皇、够级、掼蛋和斗地主的房间、规则与全部历史记录。</p>
      <button disabled={busy || !!pending} onClick={() => void exportAll()}>{busy && fullExportMessage.startsWith("正在") ? "正在生成备份…" : "备份全部数据"}</button>
      {fullExportMessage && <p role="status" className="hint">{fullExportMessage}</p>}
      {fullExportError && <p role="alert" className="error">备份失败：{fullExportError}</p>}
    </section>
    <FullRestorePanel api={api} onImported={onImported} onBusy={setFullBusy} />
    <section className="data-panel"><h2>导出保皇数据</h2><p className="hint">下载保皇玩家、房间、积分方案、对局与历史修订的 JSON 备份。够级历史请在够级页面单独导出。</p>
      <button disabled={busy || !!pending} onClick={() => void run(async () => download(`同桌保皇备份-${new Date().toISOString().slice(0,10)}.json`,await api.exportData()))}>导出保皇数据</button>
    </section>
    <section className="data-panel"><h2>导入保皇数据</h2><p className="hint">支持保皇 V0.2 云端 JSON 和新版备份，最多 2 MiB、2,000 局。够级备份请在够级页面导入；旧战绩按原局规则验证，不会清空云端数据。</p>
      <label>选择备份文件<input aria-label="选择备份文件" type="file" accept="application/json,.json" disabled={busy || !!pending} onChange={e => void chooseFile(e.target.files?.[0])} /></label>
      {fileName && <p className="hint import-filename">{fileName}</p>}
      {busy && <p role="status">正在验证或处理，请稍候…</p>}
      {error && <div className="error" role="alert">{error}</div>}
      {backup !== undefined && !pending && !report && <button disabled={busy} onClick={() => void refreshPreview()}>重新读取云端并验证</button>}
      {pending && <div className="notice" role="status"><strong>正在等待本次导入结果</strong><p>连接中断时，先查询结果或重试同一请求，避免重复操作。请求编号：{pending.requestId}</p>
        <button disabled={busy} onClick={() => void run(async () => {
          const { report } = await api.importResult(pending.requestId);
          if (report) await finish(report); else setError("尚未查到已提交结果，可以重试同一请求。请勿重新创建导入。");
        })}>查询导入结果</button>{" "}<button disabled={busy} onClick={() => void submit(pending)}>重试同一导入请求</button>
      </div>}
      {preview && !report && <>
        <h3>验证结果</h3><p>文件结构验证通过。{preview.blockers.length ? "仍有需要处理的关联或重复问题。" : "当前选择通过关联检查。"}</p>
        <div className="import-counts">{Object.entries(preview.counts).map(([k,n]) => <span key={k}>{statusNames[k as keyof typeof statusNames]} <strong>{n}</strong></span>)}</div>
        <p className="hint">数量包含成员及配置版本；完全重复自动跳过，内容冲突默认保留云端。选择选项不会立即写入。</p>
        <label>记录筛选<select value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}>
          <option value="attention">冲突与疑似重复</option><option value="all">全部记录</option>
          {Object.entries(statusNames).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <div className="import-items">{shown.slice(page*20,page*20+20).map(i => <article className="import-item" key={i.key}>
          <strong>{kindNames[i.kind]} · {i.label}</strong><small>{statusNames[i.status]} · {i.key}</small>
          {i.reason && <p className="hint">{i.reason}</p>}
          {i.candidates.map(c => <p className="hint" key={c.key}>疑似：{c.label}（{c.key}）</p>)}
          {i.status !== "duplicate" && <label>处理方式<select aria-label={`处理 ${i.key}`} disabled={busy || !!pending} value={effectiveChoice(i)} onChange={e => {
            invalidate(); setChoices(prev => ({ ...prev,[i.key]: e.target.value as ImportChoice }));
          }}>
            {i.status === "conflict" ? <><option value="keep">A. 保留云端记录</option><option value="replace" disabled={!i.canReplace}>B. 使用备份记录恢复</option><option value="skip">C. 暂时跳过</option></> :
              <>{i.status === "suspected" && <option value="review" disabled>请人工核对</option>}<option value="add">{i.status === "suspected" ? "确认是不同记录，新增" : "新增"}</option><option value="skip">暂时跳过</option></>}
          </select></label>}
          {i.status !== "duplicate" && <Difference item={i} />}
        </article>)}</div>
        {!shown.length && <p className="hint">此分类没有记录。</p>}
        {shown.length > 20 && <div className="import-pagination"><button disabled={page===0} onClick={() => setPage(p => p-1)}>上一页</button><span>{page+1} / {Math.ceil(shown.length/20)}</span><button disabled={(page+1)*20>=shown.length} onClick={() => setPage(p => p+1)}>下一页</button></div>}
        {dirty && <p className="notice">选择已改变，请重新验证以更新关联检查和最终预览。</p>}
        {!!preview.blockers.length && <div className="error"><strong>暂不能确认导入</strong><ul>{preview.blockers.map((b,i) => <li key={i}>{b}</li>)}</ul></div>}
        <h3>最终变更预览</h3><p>新增 {preview.changes.added} 项 · 恢复 {preview.changes.replaced} 项 · 保留云端 {preview.changes.kept} 项 · 暂时跳过 {preview.changes.skipped} 项 · 重复跳过 {preview.changes.duplicate} 项</p>
        {preview.pointChanges.length > 0 && <details><summary>查看积分变化（由有效对局重新统计）</summary><ul>{preview.pointChanges.map(p => <li key={p.playerId}>{p.name}：{p.before} → {p.after}</li>)}</ul></details>}
        {!prepared && <button className="primary" disabled={busy || !!pending || dirty || !!preview.blockers.length} onClick={() => void run(async () => {
          const result = await api.prepareImport(backup,choices,preview.revision); setPrepared(result); setPreview(result.preview);
        })}>生成最终预览与导入前备份</button>}
        {prepared && <div className="import-confirm notice"><strong>确认前，请先保存当前云端备份</strong>
          <p>备份与最终预览来自同一云端版本。预览有效期至 {new Date(prepared.expiresAt).toLocaleTimeString("zh-CN")}；其他设备修改数据后须重新验证。</p>
          <button disabled={busy || !!pending} onClick={() => { download(`同桌导入前备份-${Date.now()}.json`,prepared.backup); setDownloaded(true); }}>下载导入前备份</button>
          <label className="import-checkbox"><input type="checkbox" checked={confirmed} disabled={!downloaded || busy || !!pending} onChange={e => setConfirmed(e.target.checked)} />我已保存备份，并确认以上新增、恢复和跳过选择</label>
          <button className="primary" disabled={busy || !!pending || !downloaded || !confirmed || dirty} onClick={() => {
            if (!preview || !prepared) return;
            void submit({ backup, choices: JSON.parse(canonical(choices)), expectedRevision: preview.revision, token: prepared.token, requestId: crypto.randomUUID() });
          }}>确认导入</button>
        </div>}
      </>}
      {report && <div className="import-report" role="status"><h3>导入完成</h3>
        <p>新增 {report.changes.added} 项，恢复 {report.changes.replaced} 项，重复跳过 {report.changes.duplicate} 项，保留云端 {report.changes.kept} 项，暂时跳过 {report.changes.skipped} 项。</p>
        <p className="hint">统计已从有效对局重新计算。请求编号：{report.requestId}</p>
        <button onClick={() => download(`同桌导入报告-${report.requestId}.json`,report)}>下载完成报告</button>
        <details><summary>处理明细</summary><ul>{report.items.map(i => <li key={i.key}>{i.label}：{choiceNames[i.decision as ImportChoice]}（{statusNames[i.status as keyof typeof statusNames]}）</li>)}</ul></details>
      </div>}
    </section>
  </section>;
}
