import { useEffect, useRef, useState } from "react";
import { CloudError, type CloudStore } from "../data/storage";
import { isUuid } from "../data/backup";
import type { Room } from "../domain/types";
import type { DeleteRoomInput, DeleteRoomPreview, DeleteRoomReport } from "../../server/room-management";
import { Modal } from "../shared/ui";

const pendingKey = "tongzhuo.pending-room-delete.v1";
export function pendingRoomDelete(): DeleteRoomInput | undefined {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    if (!raw || raw.length > 16000) return;
    const v = JSON.parse(raw);
    if (isUuid(v?.roomId) && isUuid(v?.requestId) && typeof v.token === "string" && v.token.length <= 4096 &&
      typeof v.confirmedName === "string" && v.confirmedName.length <= 100 &&
      (v.confirmationCode === undefined || v.confirmationCode === "6") &&
      Number.isSafeInteger(v.expectedRevision) && v.expectedRevision >= 0) return v;
  } catch { /* No valid pending operation. */ }
}
function clearPending() { try { sessionStorage.removeItem(pendingKey); } catch { /* Result can still be queried by ID. */ } }

export function RoomRename({ room,onSave }: { room: Room; onSave: (name: string) => Promise<boolean> }) {
  const [name,setName] = useState(room.name), [busy,setBusy] = useState(false);
  return <form className="room-rename" onSubmit={async e => { e.preventDefault(); if (busy) return; setBusy(true); try { await onSave(name); } finally { setBusy(false); } }}>
    <label>房间名称<input value={name} maxLength={100} disabled={busy} onChange={e => setName(e.target.value)} /></label>
    <button disabled={busy || !name.trim() || name.trim() === room.name}>保存名称</button>
  </form>;
}

export function RoomDeleteDialog({ api,roomId,onClose,onDeleted,onSessionExpired,onLock }: {
  api: CloudStore; roomId: string; onClose: () => void; onDeleted: () => Promise<boolean>;
  onSessionExpired: () => void; onLock: (value: boolean) => void;
}) {
  const [preview,setPreview] = useState<DeleteRoomPreview>(), [code,setCode] = useState("");
  const [pending,setPending] = useState(pendingRoomDelete), [report,setReport] = useState<DeleteRoomReport>();
  const [busy,setBusy] = useState(false), [error,setError] = useState("");
  const busyRef = useRef(false), pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => { onLock(busy || !!pending); return () => onLock(false); },[busy,pending,onLock]);
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => { if (busyRef.current || pendingRef.current) e.preventDefault(); };
    window.addEventListener("beforeunload",guard); return () => window.removeEventListener("beforeunload",guard);
  },[]);
  const fail = (e: unknown) => {
    setError((e as Error).message);
    if (e instanceof CloudError && e.status === 401) onSessionExpired();
  };
  async function run(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    try { await work(); } catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); }
  }
  async function refresh() {
    setPreview(undefined); setCode("");
    await run(async () => setPreview(await api.previewRoomDelete(roomId)));
  }
  useEffect(() => {
    let cancelled = false;
    if (!pendingRef.current) {
      busyRef.current = true; setBusy(true);
      void api.previewRoomDelete(roomId).then(p => { if (!cancelled) setPreview(p); }).catch(e => { if (!cancelled) fail(e); })
        .finally(() => { if (!cancelled) { busyRef.current = false; setBusy(false); } });
    }
    return () => { cancelled = true; };
  },[api,roomId]);
  async function finish(result: DeleteRoomReport) {
    clearPending(); setPending(undefined); setReport(result); setPreview(undefined);
    try { if (!await onDeleted()) setError("房间已永久删除，刷新统计失败，请重新读取云端。"); }
    catch { setError("房间已永久删除，刷新统计失败，请重新读取云端。"); }
  }
  async function submit(input: DeleteRoomInput) {
    await run(async () => {
      try { sessionStorage.setItem(pendingKey,JSON.stringify(input)); }
      catch { throw new Error("无法保存重试信息，请释放本标签页存储空间后再删除。"); }
      setPending(input);
      try { await finish(await api.deleteRoom(input)); }
      catch (e) {
        if (e instanceof CloudError && e.status >= 400 && e.status < 500) {
          clearPending(); setPending(undefined); setPreview(undefined); setCode("");
        }
        throw e;
      }
    });
  }
  return <Modal title="永久删除已结束房间" onClose={() => { if (!busyRef.current && !pendingRef.current) onClose(); }}>
    <div className="room-delete">
      {busy && <p role="status">正在读取或处理，请稍候…</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {pending ? <div className="notice"><strong>正在等待删除结果</strong><p>请求编号：{pending.requestId}。请查询结果或重试同一请求。</p>
        <button disabled={busy} onClick={() => void run(async () => {
          const result = await api.roomDeleteResult(pending.requestId);
          if (result.report) await finish(result.report); else setError("尚未查到已提交结果，可以重试同一请求。");
        })}>查询删除结果</button>
        <button disabled={busy} onClick={() => void submit(pending)}>重试同一删除请求</button>
      </div> : report ? <div role="status"><h3>房间已永久删除</h3><p>已删除 {report.counts.rounds} 局及其积分、修订、名单和配置历史。没有回收站。</p><button onClick={onClose}>返回房间列表</button></div> : <>
        {preview && <>
          <h3>{preview.name}</h3>
          <p>已完成 {preview.counts.rounds-preview.counts.revoked} 局有效对局，另有 {preview.counts.revoked} 局已撤销；共删除 {preview.counts.rounds} 局。</p>
          <p>涉及 {preview.players} 位参赛玩家、{preview.counts.participants} 条个人积分记录、{preview.counts.memberships} 个成员版本、{preview.counts.configs} 个配置版本和 {preview.counts.revisions} 条历史修订。</p>
          <div className="notice warning">此操作永久删除房间、全部对局及关联历史。没有回收站或恢复按钮。玩家档案、其他房间和共享积分模板保留。</div>
          <details><summary>查看个人总战绩变化</summary><ul>{preview.pointChanges.map(p => <li key={p.playerId}>{p.name}：{p.before} → {p.after} 分；{p.playedBefore} → {p.playedAfter} 局</li>)}</ul></details>
          <label>输入数字 6 确认<input autoComplete="off" inputMode="numeric" pattern="[0-9]*" maxLength={1} value={code} disabled={busy} onChange={e => setCode(e.target.value)} /></label>
          <button className="danger" disabled={busy || code !== "6"} onClick={() => void submit({ roomId,confirmedName:preview.name,confirmationCode:code,expectedRevision:preview.revision,token:preview.token,requestId:crypto.randomUUID() })}>确认永久删除</button>
        </>}
        <footer className="form-footer"><button disabled={busy} onClick={onClose}>取消</button><button disabled={busy} onClick={() => void refresh()}>重新读取删除影响</button></footer>
      </>}
    </div>
  </Modal>;
}
