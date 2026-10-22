import { useCallback, useEffect, useState, type ReactNode } from "react";
import type {
  Database,
  Mode,
  Player,
  Room,
  Round,
  Scheme,
} from "./domain/types";
import {
  addPlayer,
  changeConfig,
  createRoom,
  emptyDatabase,
  isUsed,
  now,
  removePlayer,
  replacePlayers,
  revokeRound,
  saveRound,
  statistics,
} from "./domain/store";
import { load, persist, STORAGE_KEY } from "./data/storage";
import { Avatar, Empty, Modal, Score, timeLabel } from "./components/ui";
import { HistoryList } from "./components/HistoryList";
import { Leaderboard } from "./components/Leaderboard";
import { RoomForm, MembersForm, SettingsForm } from "./components/RoomForms";
import { SchemeEditor } from "./components/SchemeEditor";
import { RoundEditor } from "./components/RoundEditor";
import { RankingsPage } from "./components/RankingsPage";

type Page =
  | { kind: "home" | "players" | "history" | "rankings" }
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
  const [initial] = useState(() => {
    try {
      return { db: load(localStorage), error: "" };
    } catch (e) {
      return { db: emptyDatabase(), error: (e as Error).message };
    }
  });
  const [db, setDb] = useState(initial.db);
  const [page, setPage] = useState<Page>({ kind: "home" });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [message, setMessage] = useState("");
  const [stale, setStale] = useState(false);
  const [allPlayers, setAllPlayers] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const close = useCallback(() => setDialog(null), []);
  useEffect(() => {
    const listener = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === null) setStale(true);
    };
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  }, []);
  function act(
    mutate: (draft: Database) => void,
    success = "已保存到此浏览器",
  ): boolean {
    try {
      if (initial.error || stale)
        throw new Error("请先备份并刷新页面，再继续操作");
      const draft = structuredClone(db);
      mutate(draft);
      persist(localStorage, draft, db.revision);
      setDb(draft);
      setMessage(success);
      return true;
    } catch (e) {
      setMessage((e as Error).message);
      return false;
    }
  }
  function quickAdd(name: string) {
    let id: string | undefined;
    const ok = act((d) => {
      id = addPlayer(d, name).id;
    });
    return ok ? id : undefined;
  }
  function go(next: Page) {
    setPage(next);
    setShowHistory(false);
    setAllPlayers(false);
    window.scrollTo(0, 0);
  }
  const playerName = (id: string) =>
    db.players.find((p) => p.id === id)?.name ?? "未知玩家";
  const roomRounds = (id: string) => db.rounds.filter((r) => r.roomId === id);
  const validRounds = db.rounds.filter((r) => !r.revokedAt);
  const openRooms = db.rooms.filter((r) => r.status !== "ended");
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
  ] as const;
  function backup() {
    try {
      download(
        `同桌备份-${new Date().toISOString().slice(0, 10)}.json`,
        localStorage.getItem(STORAGE_KEY) ?? JSON.stringify(db),
      );
      setMessage("备份文件已导出，请妥善保存。");
    } catch (e) {
      setMessage((e as Error).message);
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
          <span className={`status ${r.status}`}>{statusNames[r.status]}</span>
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
  let modal: ReactNode = null;
  if (dialog?.kind === "player")
    modal = (
      <Modal title={dialog.player ? "编辑玩家" : "添加玩家"} onClose={close}>
        <NameForm
          initial={dialog.player?.name}
          label="玩家昵称"
          onSave={(name) => {
            if (
              act((d) => {
                if (dialog.player) {
                  const p = d.players.find((p) => p.id === dialog.player!.id)!;
                  if (!name.trim()) throw new Error("请填写昵称");
                  p.name = name.trim();
                } else addPlayer(d, name);
              })
            )
              close();
          }}
        />
      </Modal>
    );
  if (dialog?.kind === "scheme")
    modal = (
      <Modal title="配置积分方案" onClose={close} wide>
        <SchemeEditor
          onSave={(scheme) => {
            if (
              act((d) => {
                d.schemes.push(scheme);
              })
            )
              close();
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
            act((d) => {
              d.schemes.push(scheme);
            })
          }
          onCreate={(name, ids, scheme, mode) => {
            let id = "";
            if (
              act((d) => {
                id = createRoom(d, name, ids, scheme, mode).id;
              })
            ) {
              close();
              go({ kind: "room", id });
            }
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
              if (
                act(
                  (d) => {
                    saveRound(d, r.id, input, dialog.round?.id);
                  },
                  dialog.round
                    ? "记录已修正，排行榜与个人战绩已重新计算"
                    : "本局已保存，积分榜已更新",
                )
              )
                close();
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
              if (
                act(
                  (d) => replacePlayers(d, r.id, ids),
                  "上场名单已更新，历史成绩完整保留",
                )
              )
                close();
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
              if (
                act((d) => {
                  if (!name.trim()) throw new Error("请填写房间名称");
                  d.rooms.find((x) => x.id === r.id)!.name = name.trim();
                  if (isNew) d.schemes.push(scheme);
                  changeConfig(d, r.id, scheme, mode);
                }, "房间设置已保存，仅影响后续对局")
              )
                close();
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
                if (
                  act((d) => {
                    const current = d.rooms.find((x) => x.id === r.id)!;
                    current.status = "ended";
                    current.endedAt = now();
                  }, "房间已结束，本场结算已生成")
                )
                  close();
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
            if (
              act(
                (d) => revokeRound(d, dialog.round.id, reason),
                "对局已撤销，统计已重新计算",
              )
            )
              close();
          }}
        />
      </Modal>
    );
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" onClick={() => go({ kind: "home" })}>
          <span className="brand-symbol">♧</span>
          <span>
            同桌<small>BOARD GAME SCOREKEEPER</small>
          </span>
        </button>
        <nav aria-label="主导航">
          {navigation.map((item) => (
            <button
              key={item.kind}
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
          <span className="local-dot" /> 本地存储版{" "}
          <span className="version">V0.1</span>
          <p>
            好朋友，同一桌。
            <br />
            每一局，都记得。
          </p>
          <button className="text-button" onClick={backup}>
            ↓ 导出数据备份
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
            <span className="local-dot" /> 数据仅保存在此浏览器
          </span>
        </header>
        {(initial.error || stale) && (
          <div className="error persistent" role="alert">
            {initial.error || "另一标签页的数据已变化，请刷新以载入最新记录。"}
            <button onClick={backup}>导出原始数据</button>
            <button onClick={() => location.reload()}>刷新页面</button>
          </div>
        )}
        {message && (
          <div className="toast" role="status">
            <span>{message}</span>
            <button aria-label="关闭提示" onClick={() => setMessage("")}>
              ×
            </button>
          </div>
        )}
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
                <button
                  className="text-button"
                  onClick={() => go({ kind: "history" })}
                >
                  查看全部历史 →
                </button>
              </div>
              {db.rooms.length ? (
                <div className="recent-list">
                  {[...db.rooms]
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
                  还没有历史房间。下一场好局，从今天开始。
                </div>
              )}
            </section>
            <div className="local-note">
              <span>◎</span>
              <div>
                <strong>记录留在这台设备上</strong>
                <p>
                  这是本地存储版本，尚未接入云端。刷新不会丢失记录，清除浏览器数据可能导致丢失。建议定期导出备份。
                </p>
              </div>
              <button onClick={backup}>导出备份</button>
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
                              act(
                                (d) => removePlayer(d, p.id),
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
                              act((d) => {
                                d.players.find((x) => x.id === p.id)!.active =
                                  true;
                              })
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
                {[...db.rooms].reverse().map(roomCard)}
              </div>
            )}
            <h2 className="spacious">全部对局</h2>
            {history(db.rounds)}
          </>
        )}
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
                        act((d) => {
                          d.rooms.find((r) => r.id === room.id)!.status =
                            room.status === "active" ? "paused" : "active";
                        })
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
          <span>LOCAL FIRST / V0.1</span>
        </footer>
      </main>
      {modal}
    </div>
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
