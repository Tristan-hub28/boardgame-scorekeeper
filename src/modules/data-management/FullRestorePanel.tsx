import { useEffect, useRef, useState } from "react";
import type { DataManagementApi } from "../../contracts/client";
import type { FullRestorePrepared, FullRestorePreview, FullRestoreReport } from "./full-backup";
import { download } from "../../shared/browser/download";

export function FullRestorePanel({ api, onImported, onBusy }: {
  api: DataManagementApi; onImported: () => Promise<unknown>; onBusy: (busy: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [backup, setBackup] = useState<unknown>();
  const [mode, setMode] = useState<"merge" | "overwrite">("merge");
  const [preview, setPreview] = useState<FullRestorePreview>();
  const [prepared, setPrepared] = useState<FullRestorePrepared>();
  const [downloaded, setDownloaded] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [report, setReport] = useState<FullRestoreReport>();
  const [requestId, setRequestId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false), requestIdRef = useRef("");
  useEffect(() => { onBusy(busy); return () => onBusy(false); }, [busy, onBusy]);
  async function run(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    try { await work(); }
    catch (e) { setError((e as Error).message || "操作失败，请重试"); }
    finally { busyRef.current = false; setBusy(false); }
  }
  function resetPreview(nextMode = mode) {
    setMode(nextMode); setPreview(undefined); setPrepared(undefined); setDownloaded(false);
    setConfirmed(false); setConfirmText(""); setReport(undefined); setRequestId(""); requestIdRef.current = "";
  }
  async function choose(file?: File) {
    if (!file || busyRef.current) return;
    resetPreview(); setBackup(undefined); setName(file.name);
    await run(async () => {
      if (file.size > 64 * 1024 * 1024) throw new Error("备份文件超过 64 MiB 限制");
      let parsed: unknown;
      try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())); }
      catch { throw new Error("请选择有效的 UTF-8 JSON 备份文件"); }
      setBackup(parsed);
      setPreview(await api.previewFullRestore(parsed, mode));
    });
  }
  async function commit() {
    if (!prepared || backup === undefined) return;
    if (busyRef.current) return;
    const id = requestIdRef.current || crypto.randomUUID();
    requestIdRef.current = id;
    setRequestId(id);
    await run(async () => {
      let result: FullRestoreReport;
      try { result = await api.commitFullRestore(backup, mode, prepared.token, id); }
      catch (original) {
        const status = await api.fullRestoreResult(id).catch(() => null);
        if (!status?.report) throw original;
        result = status.report;
      }
      setReport(result); setRequestId(""); requestIdRef.current = "";
      try { if (await onImported() === false) throw new Error("refresh failed"); }
      catch { setError("恢复已提交，但页面刷新失败；请刷新页面读取云端数据。"); }
    });
  }
  return <section className="data-panel"><h2>恢复全部数据</h2>
    <p className="hint">从本应用全量 JSON 备份恢复四种游戏。默认合并缺失记录；相同 ID 的历史冲突会阻止写入。</p>
    <label>选择备份文件<input type="file" accept=".json,application/json" disabled={busy} onChange={e => void choose(e.target.files?.[0])} /></label>
    {name && <p className="hint import-filename">{name}</p>}
    {backup !== undefined && <label>恢复模式<select value={mode} disabled={busy} onChange={e => {
      const next = e.target.value as "merge" | "overwrite";
      resetPreview(next);
      void run(async () => setPreview(await api.previewFullRestore(backup, next)));
    }}><option value="merge">智能合并（推荐）</option><option value="overwrite">覆盖已有同 ID 房间（高级）</option></select></label>}
    {preview && <div className="import-report"><h3>恢复预览</h3>
      <p>备份时间：{new Date(preview.createdAt).toLocaleString("zh-CN")}</p>
      <p>房间 {preview.counts.rooms} · 玩家 {preview.counts.players} · 对局 {preview.counts.rounds}</p>
      <p>保皇 {preview.counts.games.baohuang} · 够级 {preview.counts.games.gouji} · 掼蛋 {preview.counts.games.guandan} · 斗地主 {preview.counts.games.doudizhu}</p>
      <p>新增房间 {preview.newRooms} · 重复房间 {preview.duplicateRooms} · 新增对局 {preview.newRounds} · 跳过已有记录 {preview.skippedRows}</p>
      {mode === "overwrite" && <p>将替换 {preview.replaceRooms} 个同 ID 房间，删除备份中不存在的 {preview.removeRooms} 个现有房间及其对局。</p>}
      {!!preview.conflicts.length && <div className="error"><strong>无法恢复</strong><ul>{preview.conflicts.map((c, i) => <li key={i}>{c}</li>)}</ul></div>}
      {!prepared && <button className="primary" disabled={busy || !!preview.conflicts.length} onClick={() => void run(async () => {
        setPrepared(await api.prepareFullRestore(backup, mode));
      })}>生成最终预览</button>}
      {prepared && <div className="import-confirm notice">
        <p>确认凭据有效期至 {new Date(prepared.expiresAt).toLocaleTimeString("zh-CN")}。恢复期间若云端数据变化，系统会拒绝提交。</p>
        {mode === "overwrite" && <>
          <button disabled={busy} onClick={() => {
            if (prepared.before) {
              download(`boardgame-before-restore-${Date.now()}.json`, prepared.before);
              setDownloaded(true);
            }
          }}>下载当前云端安全备份</button>
          <label>输入“覆盖恢复”二次确认<input value={confirmText} disabled={busy} onChange={e => setConfirmText(e.target.value)} /></label>
        </>}
        <label className="import-checkbox"><input type="checkbox" checked={confirmed} disabled={busy || (mode === "overwrite" && !downloaded)} onChange={e => setConfirmed(e.target.checked)} />我已核对恢复范围{mode === "overwrite" ? "并保存当前云端安全备份" : ""}</label>
        <button className="primary" disabled={busy || !confirmed || (mode === "overwrite" && confirmText !== "覆盖恢复")}
          onClick={() => void commit()}>确认恢复</button>
      </div>}
    </div>}
    {report && <div className="notice" role="status">恢复完成：新增房间 {report.roomsAdded}，替换房间 {report.roomsReplaced}，删除额外房间 {report.roomsRemoved}，新增对局 {report.roundsAdded}。请求编号：{report.requestId}</div>}
    {error && <div className="error" role="alert">{error}{requestId && <button disabled={busy} onClick={() => void commit()}>用同一请求 ID 重试</button>}</div>}
  </section>;
}
