import { useCallback, useEffect, useRef, useState } from "react";
import type { Player, Round } from "../domain/types";
import type { ApplicationApi } from "../contracts/client";
import { emptyDatabase } from "../domain/store";
import { CloudError } from "../shared/api/errors";
import { download } from "../shared/browser/download";
import { pendingRoomDelete } from "../modules/rooms/pending-delete";
import type { PreviewGameId } from "../modules/game-catalog/registry";

type Page =
  | { kind: "catalog" | "baohuang" | "gouji" | "guandan" | "doudizhu" | "eightball" | "players" | "history" | "rankings" | "settings" | "archived" }
  | { kind: "preview"; gameId: PreviewGameId }
  | { kind: "room" | "profile"; id: string };
type Dialog =
  | { kind: "create" | "scheme" }
  | { kind: "player"; player?: Player }
  | { kind: "round"; roomId: string; round?: Round }
  | { kind: "members" | "settings" | "end"; roomId: string }
  | { kind: "revoke"; round: Round };

// Web coordination only. Game rules stay in the pure game core; transport is injected.
export function useAppController(api: ApplicationApi) {
  const [db, setDb] = useState(emptyDatabase);
  const [auth, setAuth] = useState<"checking" | "login" | "ready" | "error">("checking");
  const [authMessage, setAuthMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [hasPending, setHasPending] = useState(false);
  const busyRef = useRef(false);
  const refreshSequence = useRef(0);
  const pendingRef = useRef<{ action: string; payload: Record<string, unknown>; expectedRevision: number; requestId: string; success: string } | null>(null);
  const [page, setPage] = useState<Page>({ kind: "catalog" });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [message, setMessage] = useState("");
  const [stale, setStale] = useState(false);
  const [allPlayers, setAllPlayers] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [importLocked, setImportLocked] = useState(false);
  const [deletingRoom,setDeletingRoom] = useState<string | undefined>(() => pendingRoomDelete()?.roomId);
  const close = useCallback(() => { if (!busyRef.current) setDialog(null); }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await api.session();
        const latest = await api.load();
        if (!cancelled) { setDb(latest); setAuth("ready"); }
      } catch (error) {
        if (cancelled) return;
        if (error instanceof CloudError && error.status === 401) {
          setAuth("login");
        } else {
          setAuthMessage((error as Error).message);
          setAuth("error");
        }
      }
    })();
    return () => { cancelled = true; };
  }, [api]);

  function expired(message = "登录已过期，请重新输入内测密码。") {
    pendingRef.current = null;
    setHasPending(false);
    setDb(emptyDatabase());
    setDialog(null);
    setAuthMessage(message);
    setAuth("login");
  }

  async function refresh(): Promise<boolean> {
    if (busyRef.current) return false;
    const sequence = ++refreshSequence.current;
    setRefreshing(true);
    try {
      const latest = await api.load();
      if (sequence === refreshSequence.current) {
        setDb(latest);
        setStale(false);
        setDialog(null);
        setMessage("已读取云端最新数据");
      }
      return true;
    } catch (error) {
      if (error instanceof CloudError && error.status === 401) expired();
      else setMessage((error as Error).message);
      return false;
    } finally {
      if (sequence === refreshSequence.current) setRefreshing(false);
    }
  }

  async function commitWrite(pending: NonNullable<typeof pendingRef.current>): Promise<{ ok: boolean; entityId?: string }> {
    if (busyRef.current) return { ok: false };
    busyRef.current = true;
    setBusy(true);
    let result: { revision: number; entityId?: string };
    try {
      result = await api.command(pending.action, pending.payload, pending.expectedRevision, pending.requestId);
    } catch (error) {
      if (error instanceof CloudError && error.status === 401) expired();
      else if (error instanceof CloudError && error.status === 409) {
        pendingRef.current = null;
        setHasPending(false);
        setStale(true);
        setDialog(null);
        setMessage("云端数据已在其他设备修改。请刷新最新数据后重新操作，当前修改没有覆盖别人记录。");
      } else if (error instanceof CloudError && (error.status === 0 || error.status >= 500)) {
        pendingRef.current = pending;
        setHasPending(true);
        setMessage("无法确认本次保存结果。请检查网络后点击“重试同一请求”，避免重复记分。");
      } else {
        pendingRef.current = null;
        setHasPending(false);
        setMessage((error as Error).message);
      }
      busyRef.current = false;
      setBusy(false);
      return { ok: false };
    }
    pendingRef.current = null;
    setHasPending(false);
    try {
      const latest = await api.load();
      setDb(latest);
      setStale(false);
      setMessage(pending.success);
      return { ok: true, entityId: result.entityId };
    } catch (error) {
      if (error instanceof CloudError && error.status === 401) expired();
      else {
        setStale(true);
        setMessage("操作已提交，但读取最新云端数据失败。请刷新后继续。");
      }
      return { ok: false };
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function act(action: string, payload: Record<string, unknown>,
    success = "已保存到云端"): Promise<{ ok: boolean; entityId?: string }> {
    if (stale || refreshing) { setMessage("请先刷新云端数据，再继续操作。"); return { ok: false }; }
    if (pendingRef.current) { setMessage("请先重试上次未确认的保存请求。"); return { ok: false }; }
    const pending = { action, payload, expectedRevision: db.revision,
      requestId: crypto.randomUUID(), success };
    return commitWrite(pending);
  }

  async function quickAdd(name: string): Promise<string | undefined> {
    const result = await act("player.add", { name });
    return result.ok ? result.entityId : undefined;
  }
  function go(next: Page) {
    if (importLocked) return;
    setPage(next);
    setShowHistory(false);
    setAllPlayers(false);
    window.scrollTo(0, 0);
    if (next.kind === "room" || next.kind === "gouji") void refresh();
  }
  async function backup() {
    try {
      const content = await api.exportData();
      download(`同桌云端备份-${new Date().toISOString().slice(0, 10)}.json`, content);
      setMessage("云端数据已导出，请妥善保存。");
    } catch (error) {
      if (error instanceof CloudError && error.status === 401) expired();
      else setMessage((error as Error).message);
    }
  }
  async function signOut() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await api.logout();
      pendingRef.current = null;
      setHasPending(false);
      setDb(emptyDatabase());
      setDialog(null);
      setPage({ kind: "catalog" });
      setAuthMessage("已退出登录。");
      setAuth("login");
    } catch (error) {
      if (error instanceof CloudError && error.status === 401) expired();
      else setMessage((error as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function signIn(password: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setAuthMessage("");
    try {
      await api.login(password);
      const latest = await api.load();
      setDb(latest);
      setAuth("ready");
      setMessage("");
    } catch (error) {
      setAuthMessage((error as Error).message);
      setAuth(error instanceof CloudError && error.status !== 401 && error.status !== 429 ? "error" : "login");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function retrySession() {
    setAuth("checking");
    setAuthMessage("");
    try {
      await api.session();
      const latest = await api.load();
      setDb(latest);
      setAuth("ready");
    } catch (error) {
      setAuthMessage((error as Error).message);
      setAuth(error instanceof CloudError && error.status === 401 ? "login" : "error");
    }
  }
  function retryPending() {
    if (!pendingRef.current) return;
    const action = pendingRef.current.action;
    void commitWrite(pendingRef.current).then((result) => {
      if (!result.ok) return;
      setDialog(null);
      if (action === "room.create" && result.entityId)
        go({ kind: "room", id: result.entityId });
    });
  }
  return {
    db, auth, authMessage, busy, refreshing, hasPending, page, setPage, dialog, setDialog,
    message, setMessage, stale, allPlayers, setAllPlayers, showHistory, setShowHistory,
    importLocked, setImportLocked, deletingRoom, setDeletingRoom, close, expired, refresh,
    act, quickAdd, go, backup, signOut, signIn, retrySession, retryPending,
  };
}
