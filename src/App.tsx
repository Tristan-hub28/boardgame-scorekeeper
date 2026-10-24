import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  Database,
  Mode,
  Player,
  Room,
  Round,
  Scheme,
} from "./domain/types";
import { emptyDatabase, isUsed, statistics } from "./domain/store";
import { CloudError, CloudStore } from "./data/storage";
import { Avatar, Empty, Modal, Score, timeLabel } from "./components/ui";
import { HistoryList } from "./components/HistoryList";
import { Leaderboard } from "./components/Leaderboard";
import { RoomForm, MembersForm, SettingsForm } from "./components/RoomForms";
import { SchemeEditor } from "./components/SchemeEditor";
import { RoundEditor } from "./components/RoundEditor";
import { RankingsPage } from "./components/RankingsPage";
import { DataManagement } from "./components/DataManagement";
import { pendingRoomDelete, RoomDeleteDialog, RoomRename } from "./components/RoomManagement";

type Page =
  | { kind: "home" | "players" | "history" | "rankings" | "settings" | "archived" }
  | { kind: "room" | "profile"; id: string };
type Dialog =
  | { kind: "create" | "scheme" }
  | { kind: "player"; player?: Player }
  | { kind: "round"; roomId: string; round?: Round }
  | { kind: "members" | "settings" | "end"; roomId: string }
  | { kind: "revoke"; round: Round };
const statusNames = { active: "进行中", paused: "已暂停", ended: "已结束" };
const modeName = (mode: Mode) =>
  mode === "standard" ? "标准计分" : "综合计分";
function download(name: string, content: string) {
  const url = URL.createObjectURL(
    new Blob([content], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export default function App() {
  const [api] = useState(() => new CloudStore());
  const [db, setDb] = useState(emptyDatabase);
  const [auth, setAuth] = useState<"checking" | "login" | "ready" | "error">("checking");
  const [authMessage, setAuthMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [hasPending, setHasPending] = useState(false);
  const busyRef = useRef(false);
  const refreshSequence = useRef(0);
  const pendingRef = useRef<{ action: string; payload: Record<string, unknown>; expectedRevision: number; requestId: string; success: string } | null>(null);
  const [page, setPage] = useState<Page>({ kind: "home" });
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
    if (next.kind === "room") void refresh();
  }
  const playerName = (id: string) =>
    db.players.find((p) => p.id === id)?.name ?? "未知玩家";
  const roomRounds = (id: string) => db.rounds.filter((r) => r.roomId === id);
  const validRounds = db.rounds.filter((r) => !r.revokedAt);
  const visibleRooms = db.rooms.filter(r => !r.archivedAt);
  const archivedRooms = db.rooms.filter(r => r.archivedAt);
  const openRooms = visibleRooms.filter((r) => r.status !== "ended");
  const room =
    page.kind === "room" ? db.rooms.find((r) => r.id === page.id) : undefined;
  const profile =
    page.kind === "profile"
      ? db.players.find((p) => p.id === page.id)
      : undefined;
  const navigation = [
    { kind: "home", label: "概览", icon: "⌂" },
    { kind: "rankings", label: "排行榜", icon: "♔" },
    { kind: "players", label: "玩家库", icon: "♧" },
    { kind: "history", label: "历史战绩", icon: "◷" },
    { kind: "settings", label: "设置", icon: "⚙" },
  ] as const;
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
      setPage({ kind: "home" });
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
  const latestSchemes = db.schemes.filter(
    (s) =>
      !db.schemes.some(
        (other) => other.id === s.id && other.version > s.version,
      ),
  );
  const ranking = (rounds: Round[], ids: string[]) => (
    <Leaderboard
      db={db}
      rounds={rounds}
      ids={ids}
      onProfile={(id) => go({ kind: "profile", id })}
    />
  );
  function roomCard(r: Room) {
    const count = roomRounds(r.id).filter((r) => !r.revokedAt).length;
    return (
      <button
        className="room-card"
        key={r.id}
        onClick={() => go({ kind: "room", id: r.id })}
      >
        <div className="section-title">
          <span className="game-symbol">♠</span>
          <span className={`status ${r.status}`}>{r.archivedAt ? "已归档 · " : ""}{statusNames[r.status]}</span>
        </div>
        <h3>{r.name}</h3>
        <p>
          五人保皇 <span>·</span> {count} 局已完成
        </p>
        <div className="room-card-bottom">
          <div className="avatar-stack">
            {r.currentPlayerIds.map((id, i) => (
              <Avatar key={id} name={playerName(id)} index={i} />
            ))}
          </div>
          <span className="arrow">↗</span>
        </div>
        <small>{timeLabel(r.createdAt)}</small>
      </button>
    );
  }
  const history = (rounds: Round[]) => (
    <HistoryList
      db={db}
      rounds={rounds}
      onEdit={(round) =>
        setDialog({ kind: "round", roomId: round.roomId, round })
      }
      onRevoke={(round) => setDialog({ kind: "revoke", round })}
    />
  );
  if (auth !== "ready")
    return <LoginGate state={auth} message={authMessage} busy={busy}
      onLogin={signIn} onRetry={retrySession} />;
  let modal: ReactNode = null;
  if (dialog?.kind === "player")
    modal = (
      <Modal title={dialog.player ? "编辑玩家" : "添加玩家"} onClose={close}>
        <NameForm
          initial={dialog.player?.name}
          label="玩家昵称"
          onSave={(name) => {
            void act(dialog.player ? "player.rename" : "player.add",
              dialog.player ? { playerId: dialog.player.id, name } : { name })
              .then((result) => { if (result.ok) close(); });
          }}
        />
      </Modal>
    );
  if (dialog?.kind === "scheme")
    modal = (
      <Modal title="配置积分方案" onClose={close} wide>
        <SchemeEditor
          onSave={(scheme) => {
            void act("scheme.add", { scheme })
              .then((result) => { if (result.ok) close(); });
          }}
        />
      </Modal>
    );
  if (dialog?.kind === "create")
    modal = (
      <Modal title="创建新房间" onClose={close} wide>
        <RoomForm
          db={db}
          schemes={latestSchemes}
          quickAdd={quickAdd}
          onSaveScheme={(scheme) =>
            act("scheme.add", { scheme }).then((result) => result.ok)
          }
          onCreate={(name, ids, scheme, mode) => {
            void act("room.create", { name, playerIds: ids,
              scheme: { id: scheme.id, version: scheme.version }, mode })
              .then((result) => {
                if (result.ok && result.entityId) {
                  close();
                  go({ kind: "room", id: result.entityId });
                }
              });
          }}
        />
      </Modal>
    );
  if (dialog && "roomId" in dialog) {
    const r = db.rooms.find((r) => r.id === dialog.roomId)!;
    if (dialog.kind === "round")
      modal = (
        <Modal
          title={
            dialog.round ? `修改第 ${dialog.round.number} 局` : "记录新一局"
          }
          onClose={close}
          wide
        >
          <RoundEditor
            room={r}
            players={db.players}
            initial={dialog.round}
            onSave={(input) => {
              void act("round.save", { roomId: r.id, ...(dialog.round ? { roundId: dialog.round.id } : {}), input },
                dialog.round ? "记录已修正，排行榜与个人战绩已重新计算" : "本局已保存，积分榜已更新")
                .then((result) => { if (result.ok) close(); });
            }}
          />
        </Modal>
      );
    if (dialog.kind === "members")
      modal = (
        <Modal title="更换上场玩家" onClose={close} wide>
          <MembersForm
            db={db}
            room={r}
            quickAdd={quickAdd}
            onSave={(ids) => {
              void act("room.replacePlayers", { roomId: r.id, playerIds: ids },
                "上场名单已更新，历史成绩完整保留")
                .then((result) => { if (result.ok) close(); });
            }}
          />
        </Modal>
      );
    if (dialog.kind === "settings")
      modal = (
        <Modal title="房间设置" onClose={close} wide>
          <SettingsForm
            room={r}
            schemes={latestSchemes}
            onSave={(name, scheme, mode, isNew) => {
              void act("room.update", { roomId: r.id, name, mode,
                ...(isNew ? { newScheme: scheme } : { scheme: { id: scheme.id, version: scheme.version } }) },
                "房间设置已保存，仅影响后续对局")
                .then((result) => { if (result.ok) close(); });
            }}
          />
        </Modal>
      );
    if (dialog.kind === "end")
      modal = (
        <Modal title="结束本场游戏" onClose={close}>
          <p>
            结束「{r.name}
            」后将生成本场结算报告，不能再新增对局。历史记录仍可查看与纠错。
          </p>
          <p className="hint">如果只是暂时离开，可以关闭网页或暂停房间。</p>
          <footer className="form-footer">
            <button onClick={close}>继续游戏</button>
            <button
              className="primary"
              onClick={() => {
                void act("room.setStatus", { roomId: r.id, status: "ended" },
                  "房间已结束，本场结算已生成")
                  .then((result) => { if (result.ok) close(); });
              }}
            >
              确认结束
            </button>
          </footer>
        </Modal>
      );
  }
  if (dialog?.kind === "revoke")
    modal = (
      <Modal title={`撤销第 ${dialog.round.number} 局`} onClose={close}>
        <p className="hint">原始记录会保留，该局将从排行榜与个人战绩中排除。</p>
        <NameForm
          label="撤销原因"
          onSave={(reason) => {
            void act("round.revoke", { roundId: dialog.round.id, reason },
              "对局已撤销，统计已重新计算")
              .then((result) => { if (result.ok) close(); });
          }}
        />
      </Modal>
    );
  return (
    <div className="app-shell" data-busy={busy || refreshing} aria-busy={busy || refreshing}>
      <aside className="sidebar">
        <button className="brand" disabled={importLocked} onClick={() => go({ kind: "home" })}>
          <span className="brand-symbol">♧</span>
          <span>
            同桌<small>BOARD GAME SCOREKEEPER</small>
          </span>
        </button>
        <nav aria-label="主导航">
          {navigation.map((item) => (
            <button
              key={item.kind}
              disabled={importLocked}
              className={
                page.kind === item.kind ||
                (item.kind === "home" && page.kind === "room") ||
                (item.kind === "players" && page.kind === "profile")
                  ? "active"
                  : ""
              }
              onClick={() => go({ kind: item.kind })}
            >
              <span>{item.icon}</span>
              {item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="local-dot" /> 云端版{" "}
          <span className="version">v1.3.0</span>
          <p>
            好朋友，同一桌。
            <br />
            每一局，都记得。
          </p>
          <button className="text-button" disabled={importLocked} onClick={backup}>
            ↓ 导出数据备份
          </button>
          <button className="text-button" disabled={importLocked} onClick={() => void signOut()}>
            退出登录
          </button>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <span>
            {page.kind === "room"
              ? "房间 / 五人保皇"
              : page.kind === "profile"
                ? "玩家库 / 个人档案"
                : "朋友之间的游戏记录"}
          </span>
          <span className="local-status">
            <span className="local-dot" /> {busy ? "正在保存到云端…" : refreshing ? "正在读取云端…" : "云端数据已连接"}
          </span>
        </header>
        {stale && (
          <div className="error persistent" role="alert">
            云端数据需要刷新，刷新前不能继续修改。
            <button onClick={() => void refresh()}>读取最新数据</button>
          </div>
        )}
        {message && (
          <div className="toast" role="status">
            <span>{message}</span>
            {hasPending && <button onClick={() => {
              if (!pendingRef.current) return;
              const action = pendingRef.current.action;
              void commitWrite(pendingRef.current).then((result) => {
                if (!result.ok) return;
                setDialog(null);
                if (action === "room.create" && result.entityId)
                  go({ kind: "room", id: result.entityId });
              });
            }}>重试同一请求</button>}
            <button aria-label="关闭提示" onClick={() => setMessage("")}>
              ×
            </button>
          </div>
        )}
        {page.kind === "settings" && <DataManagement api={api} onImported={refresh} onSessionExpired={expired} onLock={setImportLocked} />}
        {page.kind === "home" && (
          <>
            <div className="page-heading">
              <div>
                <div className="eyebrow">LET’S PLAY TOGETHER</div>
                <h1>好朋友，来一局。</h1>
                <p>把计分交给同桌，把快乐留在桌上。</p>
              </div>
              <button
                className="primary"
                onClick={() => setDialog({ kind: "create" })}
              >
                ＋ 创建新房间
              </button>
            </div>
            <div className="metric-grid">
              <Metric
                label="未结束的房间"
                value={openRooms.length}
                note="随时回来，接着玩"
              />
              <Metric
                label="已记录对局"
                value={validRounds.length}
                note="每一局都有迹可循"
              />
              <Metric
                label="我的玩家"
                value={db.players.filter((p) => p.active).length}
                note="老朋友，也欢迎新朋友"
              />
            </div>
            <section>
              <div className="section-title spacious">
                <div>
                  <h2>继续游戏</h2>
                  <p className="hint">一桌未完，快乐待续。</p>
                </div>
                <span className="muted">{openRooms.length} 个房间</span>
              </div>
              {openRooms.length ? (
                <div className="room-grid">
                  {[...openRooms].reverse().map(roomCard)}
                </div>
              ) : (
                <div className="start-card">
                  <div className="start-illustration">
                    <span>♠</span>
                    <span>♧</span>
                    <span>♠</span>
                  </div>
                  <div>
                    <h2>
                      {db.rooms.length
                        ? "准备好，再开一桌"
                        : "第一桌，从这里开始"}
                    </h2>
                    <p>添加五位朋友，约定积分规则，就可以开局了。</p>
                    <button
                      className="primary"
                      onClick={() => setDialog({ kind: "create" })}
                    >
                      {db.rooms.length
                        ? "创建下一间房间 →"
                        : "创建你的第一间房间 →"}
                    </button>
                  </div>
                </div>
              )}
            </section>
            <section>
              <div className="section-title spacious">
                <h2>最近房间</h2>
                <button className="text-button" onClick={() => go({ kind:"archived" })}>归档房间（{archivedRooms.length}）</button>
                <button
                  className="text-button"
                  onClick={() => go({ kind: "history" })}
                >
                  查看全部历史 →
                </button>
              </div>
              {visibleRooms.length ? (
                <div className="recent-list">
                  {[...visibleRooms]
                    .reverse()
                    .slice(0, 5)
                    .map((r) => (
                      <button
                        key={r.id}
                        onClick={() => go({ kind: "room", id: r.id })}
                      >
                        <span className="game-symbol small">♠</span>
                        <span className="recent-name">
                          <strong>{r.name}</strong>
                          <small>保皇 · {timeLabel(r.createdAt)}</small>
                        </span>
                        <span className={`status ${r.status}`}>
                          {statusNames[r.status]}
                        </span>
                        <span>→</span>
                      </button>
                    ))}
                </div>
              ) : (
                <div className="quiet-empty">
                  常用列表暂无房间。可以创建新房间，或查看归档房间。
                </div>
              )}
            </section>
            <div className="local-note">
              <span>◎</span>
              <div>
                <strong>记录保存在云端</strong>
                <p>
                  手机和电脑登录后读取同一份记录。其他设备修改后，请刷新获取最新数据；可以随时导出云端备份。
                </p>
              </div>
              <button onClick={() => void refresh()}>刷新云端数据</button>
            </div>
          </>
        )}
        {page.kind === "rankings" && (
          <RankingsPage
            db={db}
            onProfile={(id) => go({ kind: "profile", id })}
          />
        )}
        {page.kind === "players" && (
          <>
            <div className="page-heading">
              <div>
                <div className="eyebrow">YOUR PEOPLE</div>
                <h1>玩家库</h1>
                <p>朋友的每次上场，都有自己的记录。</p>
              </div>
              <button
                className="primary"
                onClick={() => setDialog({ kind: "player" })}
              >
                ＋ 添加玩家
              </button>
            </div>
            {db.players.length ? (
              <div className="players-grid">
                {db.players.map((p, i) => {
                  const s = statistics(validRounds, [p.id])[0];
                  return (
                    <article className="player-card" key={p.id}>
                      <button
                        className="profile-link"
                        onClick={() => go({ kind: "profile", id: p.id })}
                      >
                        <Avatar name={p.name} index={i} />
                        <h3>{p.name}</h3>
                        <span className="muted">
                          {p.active
                            ? `${s.played} 局 · 胜率 ${s.winRate}%`
                            : "已停用"}
                        </span>
                        <Score value={s.points} />
                      </button>
                      <div className="player-card-actions">
                        <button
                          onClick={() =>
                            setDialog({ kind: "player", player: p })
                          }
                        >
                          编辑昵称
                        </button>
                        {p.active ? (
                          <button
                            className="text-button danger"
                            onClick={() =>
                              void act(
                                "player.remove", { playerId: p.id },
                                isUsed(db, p.id)
                                  ? "玩家已停用，历史战绩保留"
                                  : "未使用玩家已删除",
                              )
                            }
                          >
                            {isUsed(db, p.id) ? "停用" : "删除"}
                          </button>
                        ) : (
                          <button
                            onClick={() =>
                              void act("player.restore", { playerId: p.id })
                            }
                          >
                            恢复玩家
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <Empty title="把朋友们加进来">
                每位玩家都有独立 ID，昵称可以随时修改。
              </Empty>
            )}
            <p className="hint">
              已经参与房间的玩家只能停用，历史成绩会保留。未结束房间的当前玩家需要先换下。
            </p>
          </>
        )}
        {page.kind === "history" && (
          <>
            <div className="page-heading">
              <div>
                <div className="eyebrow">EVERY ROUND COUNTS</div>
                <h1>历史战绩</h1>
                <p>
                  {db.rooms.length} 个房间 · {validRounds.length} 局有效记录
                </p>
              </div>
              <button onClick={backup}>↓ 导出全部记录</button>
            </div>
            {db.rooms.length > 0 && (
              <div className="room-grid history-rooms">
                {[...visibleRooms].reverse().map(roomCard)}
              </div>
            )}
            <h2 className="spacious">全部对局</h2>
            <button onClick={() => go({ kind:"archived" })}>查看归档房间（{archivedRooms.length}）</button>
            {history(db.rounds)}
          </>
        )}
        {page.kind === "archived" && <>
          <div className="page-heading"><div><h1>归档房间</h1><p>全部数据与个人战绩保留，可随时取消归档。</p></div><button onClick={() => go({ kind:"home" })}>返回常用房间</button></div>
          {archivedRooms.length ? <div className="room-grid">{[...archivedRooms].reverse().map(roomCard)}</div> : <Empty title="暂无归档房间">已结束的房间可以归档到这里。</Empty>}
        </>}
        {page.kind === "room" && !room && <Empty title="房间不存在或已永久删除">请返回概览读取最新房间列表。</Empty>}
        {room && (
          <>
            <button
              className="text-button back"
              onClick={() => go({ kind: "home" })}
            >
              ← 返回概览
            </button>
            <div className="page-heading">
              <div>
                <div className="eyebrow">
                  五人保皇{" "}
                  <span className={`status ${room.status}`}>
                    {statusNames[room.status]}
                  </span>
                </div>
                <h1>{room.name}</h1>
                <p>
                  {room.scheme.name} · v{room.scheme.version} ·{" "}
                  {modeName(room.mode)}
                </p>
              </div>
              <button
                className="primary"
                disabled={room.status !== "active"}
                onClick={() => setDialog({ kind: "round", roomId: room.id })}
              >
                ＋ 记录新一局
              </button>
            </div>
            {room.status === "ended" && (
              <div className="report-banner">
                <span>✓</span>
                <div>
                  <h2>本场结算报告</h2>
                  <p>
                    {timeLabel(room.createdAt)} — {timeLabel(room.endedAt!)} ·{" "}
                    {roomRounds(room.id).filter((r) => !r.revokedAt).length}{" "}
                    局有效对局。下方展示全部参与者最终战绩，历史纠错会同步更新结算。
                  </p>
                </div>
              </div>
            )}
            {room.archivedAt && <p className="notice">此房间已归档，所有战绩仍计入个人统计。</p>}
            {room.status === "ended" && <section className="panel ended-room-management"><h2>已结束房间管理</h2>
              <RoomRename key={`${room.id}:${room.name}`} room={room} onSave={async name => (await act("room.rename",{ roomId:room.id,name },"房间名称已保存")).ok} />
              <div className="room-management-actions">
                <button disabled={busy || refreshing || stale || hasPending} onClick={() => void act("room.archive",{ roomId:room.id,archived:!room.archivedAt },room.archivedAt ? "已取消归档" : "房间已归档")}>{room.archivedAt ? "取消归档" : "归档房间"}</button>
                <button className="danger" disabled={busy || refreshing || stale || hasPending} onClick={() => setDeletingRoom(room.id)}>永久删除房间</button>
              </div>
            </section>}
            {room.status === "paused" && (
              <div className="notice warning">
                房间已暂停。恢复后可以继续记录新对局。
              </div>
            )}
            <div className="room-toolbar">
              <span>
                <strong>
                  {roomRounds(room.id).filter((r) => !r.revokedAt).length}
                </strong>{" "}
                局已完成
              </span>
              <div>
                {room.status !== "ended" && (
                  <>
                    <button
                      onClick={() =>
                        setDialog({ kind: "members", roomId: room.id })
                      }
                    >
                      更换玩家
                    </button>
                    <button
                      onClick={() =>
                        setDialog({ kind: "settings", roomId: room.id })
                      }
                    >
                      房间设置
                    </button>
                    <button
                      onClick={() =>
                        void act("room.setStatus", { roomId: room.id,
                          status: room.status === "active" ? "paused" : "active" })
                      }
                    >
                      {room.status === "active" ? "暂停房间" : "恢复游戏"}
                    </button>
                    <button
                      className="text-button danger"
                      onClick={() =>
                        setDialog({ kind: "end", roomId: room.id })
                      }
                    >
                      结束房间
                    </button>
                  </>
                )}
              </div>
            </div>
            <section className="panel">
              <div className="section-title panel-header">
                <h2>积分榜</h2>
                <div className="segmented">
                  <button
                    className={
                      !allPlayers && room.status !== "ended" ? "selected" : ""
                    }
                    onClick={() => setAllPlayers(false)}
                    disabled={room.status === "ended"}
                  >
                    当前玩家
                  </button>
                  <button
                    className={
                      allPlayers || room.status === "ended" ? "selected" : ""
                    }
                    onClick={() => setAllPlayers(true)}
                  >
                    全部参与者
                  </button>
                </div>
              </div>
              {ranking(
                roomRounds(room.id),
                allPlayers || room.status === "ended"
                  ? [...new Set(room.memberships.flatMap((m) => m.playerIds))]
                  : room.currentPlayerIds,
              )}
              <p className="table-note">
                胜率 = 胜利局数 ÷ 有效参与局数（含平局）。撤销对局不计入统计。
              </p>
            </section>
            <details className="membership-log">
              <summary>查看成员与计分方案变更</summary>
              {room.memberships.map((m, i) => (
                <p key={`m${i}`}>
                  {timeLabel(m.at)} · {i === 0 ? "开场名单" : "更换玩家"}：
                  {m.playerIds.map(playerName).join("、")}
                </p>
              ))}
              {room.configHistory.map((c, i) => (
                <p key={`c${i}`}>
                  {timeLabel(c.at)} · {c.scheme.name} v{c.scheme.version} ·{" "}
                  {modeName(c.mode)}
                </p>
              ))}
            </details>
            <div className="section-title spacious">
              <h2>
                本房间对局{" "}
                <span className="count">{roomRounds(room.id).length}</span>
              </h2>
              <button
                className="text-button"
                onClick={() => setShowHistory(!showHistory)}
              >
                {showHistory ? "收起历史" : "查看历史对局 ↓"}
              </button>
            </div>
            {history(
              showHistory ? roomRounds(room.id) : roomRounds(room.id).slice(-3),
            )}
          </>
        )}
        {profile &&
          (() => {
            const s = statistics(validRounds, [profile.id])[0];
            const rooms = db.rooms.filter((r) =>
              r.memberships.some((m) => m.playerIds.includes(profile.id)),
            );
            return (
              <>
                <button
                  className="text-button back"
                  onClick={() => go({ kind: "players" })}
                >
                  ← 返回玩家库
                </button>
                <div className="page-heading">
                  <div className="profile-heading">
                    <Avatar name={profile.name} />
                    <div>
                      <div className="eyebrow">PLAYER PROFILE · 保皇</div>
                      <h1>{profile.name}</h1>
                      <p>
                        {profile.active
                          ? "一起上场的朋友"
                          : "已停用 · 历史记录完整保留"}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() =>
                      setDialog({ kind: "player", player: profile })
                    }
                  >
                    编辑昵称
                  </button>
                </div>
                <div className="metric-grid">
                  <Metric
                    label="累计积分"
                    value={s.points}
                    note="跨房间累计，仅统计有效对局"
                  />
                  <Metric
                    label="累计参与"
                    value={`${s.played} 局`}
                    note={`${s.wins} 胜 / ${s.losses} 负 / ${s.draws} 平`}
                  />
                  <Metric
                    label="胜率"
                    value={`${s.winRate}%`}
                    note="胜利局数 / 有效参与局数"
                  />
                </div>
                <h2 className="spacious">历史房间</h2>
                {rooms.length ? (
                  <div className="room-grid">{rooms.map(roomCard)}</div>
                ) : (
                  <Empty title="还未参与房间">邀请这位朋友开始第一局。</Empty>
                )}
                <h2 className="spacious">个人对局与积分记录</h2>
                {history(
                  db.rounds.filter((r) => r.playerIds.includes(profile.id)),
                )}
                <p className="hint">玩家唯一 ID：{profile.id}</p>
              </>
            );
          })()}
        <footer className="page-footer">
          <span>同桌 · 让每一局都有记录</span>
          <span>CLOUD / v1.3.0</span>
        </footer>
      </main>
      {modal}
      {deletingRoom && <RoomDeleteDialog api={api} roomId={deletingRoom} onClose={() => setDeletingRoom(undefined)} onLock={setImportLocked} onSessionExpired={expired}
        onDeleted={async () => { const ok = await refresh(); setPage({ kind:"home" }); return ok; }} />}
    </div>
  );
}
function LoginGate({ state, message, busy, onLogin, onRetry }: {
  state: "checking" | "login" | "error";
  message: string;
  busy: boolean;
  onLogin: (password: string) => Promise<void>;
  onRetry: () => Promise<void>;
}) {
  const [password, setPassword] = useState("");
  return (
    <main className="login-screen">
      <div className="login-card">
        <div className="brand-symbol">♧</div>
        <h1>同桌</h1>
        <p>好朋友，同一桌。输入内测访问密码，继续记录每一局。</p>
        {state === "checking" ? <p role="status">正在连接云端…</p> :
          state === "error" ? (
            <>
              <p className="error" role="alert">{message || "云端暂时不可用，请检查网络后重试。"}</p>
              <button className="primary" onClick={() => void onRetry()}>重试连接</button>
            </>
          ) : (
            <form onSubmit={(event) => {
              event.preventDefault();
              void onLogin(password).finally(() => setPassword(""));
            }}>
              <label htmlFor="access-password">内测访问密码</label>
              <input id="access-password" type="password" autoComplete="current-password"
                required value={password} onChange={(event) => setPassword(event.target.value)} />
              {message && <p className="error" role="alert">{message}</p>}
              <button className="primary" type="submit" disabled={busy || !password}>进入计分器</button>
            </form>
          )}
      </div>
    </main>
  );
}
function Metric({
  label,
  value,
  note,
}: {
  label: string;
  value: string | number;
  note: string;
}) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}
function NameForm({
  initial = "",
  label,
  onSave,
}: {
  initial?: string;
  label: string;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(value);
      }}
    >
      <label>
        {label}
        <input
          autoFocus
          required
          maxLength={label.includes("原因") ? 300 : 30}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <footer className="form-footer">
        <button className="primary" type="submit" disabled={!value.trim()}>
          保存
        </button>
      </footer>
    </form>
  );
}
