import { LoginGate } from "../modules/auth/LoginGate";
import { RoomPage } from "../games/baohuang/ui/RoomPage";
import { statistics } from "../games/baohuang/core/statistics";
import { statusNames } from "../modules/rooms/presentation";
import { useState, type ReactNode } from "react";
import type {
  Room,
  Round,
} from "../domain/types";
import { isUsed } from "../domain/store";
import { CloudStore } from "../data/cloud-store";
import { useAppController } from "./useAppController";
import { Avatar, Empty, Modal, Score, timeLabel, Metric, NameForm } from "../shared/ui";
import { HistoryList } from "../games/baohuang/ui/HistoryList";
import { Leaderboard } from "../games/baohuang/ui/Leaderboard";
import { RoomForm, MembersForm, SettingsForm } from "../games/baohuang/ui/RoomForms";
import { SchemeEditor } from "../games/baohuang/ui/SchemeEditor";
import { RoundEditor } from "../games/baohuang/ui/RoundEditor";
import { RankingsPage } from "../modules/rankings/RankingsPage";
import { DataManagement } from "../modules/data-management/DataManagement";
import { RoomDeleteDialog, RoomRename } from "../modules/rooms/RoomManagement";
import { RoomCard } from "../modules/rooms/RoomCard";
import { baohuangMetadata } from "../games/baohuang/metadata";
import { GameCatalogPage } from "../modules/game-catalog/GameCatalogPage";
import { GamePreviewPage } from "../modules/game-catalog/GamePreviewPage";
import { previewGames, type CategoryId } from "../modules/game-catalog/registry";
import { GoujiApp } from "../games/gouji/ui/GoujiApp";
import { GuandanApp } from "../games/guandan/ui/GuandanApp";
import { DoudizhuApp } from "../games/doudizhu/ui/DoudizhuApp";
import { EightBallApp } from "../games/eightball/ui/EightBallApp";

export default function App() {
  const [api] = useState(() => new CloudStore());
  const {
    db, auth, authMessage, busy, refreshing, hasPending, page, setPage, dialog, setDialog,
    message, setMessage, stale, allPlayers, setAllPlayers, showHistory, setShowHistory,
    importLocked, setImportLocked, deletingRoom, setDeletingRoom, close, expired, refresh,
    act, quickAdd, go, backup, signOut, signIn, retrySession, retryPending,
  } = useAppController(api);
  const [expandedCategories, setExpandedCategories] = useState<ReadonlySet<CategoryId>>(
    () => new Set<CategoryId>(["cards"]),
  );
  const toggleCategory = (category: CategoryId) => setExpandedCategories(previous => {
    const next = new Set(previous);
    if (next.has(category)) next.delete(category);
    else next.add(category);
    return next;
  });
  const previewGame = page.kind === "preview"
    ? previewGames.find(game => game.id === page.gameId)
    : undefined;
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
    { kind: "catalog", label: page.kind === "eightball" ? "对局" : "房间", icon: "⌂" },
    { kind: "rankings", label: "排行榜", icon: "♔" },
    { kind: "players", label: "玩家库", icon: "♧" },
    { kind: "history", label: "历史战绩", icon: "◷" },
    { kind: "settings", label: "设置", icon: "⚙" },
  ] as const;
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
      <RoomCard key={r.id} room={r} gameName={baohuangMetadata.name} symbol="♠"
        completedRounds={count} players={r.currentPlayerIds.map(id => ({ id, name: playerName(id) }))}
        onOpen={() => go({ kind: "room", id: r.id })} />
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
        <button className="brand" disabled={importLocked} onClick={() => go({ kind: "catalog" })}>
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
                (item.kind === "catalog" && ["baohuang", "gouji", "guandan", "doudizhu", "eightball", "room", "preview", "archived"].includes(page.kind)) ||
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
          <span className="version">v1.7.0</span>
          <p>
            好朋友，同一桌。
            <br />
            每一局，都记得。
          </p>
          <button className="text-button" disabled={importLocked} onClick={backup}>
            ↓ 导出保皇备份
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
              : page.kind === "catalog"
                ? "房间 / 游戏分类"
                : page.kind === "baohuang"
                  ? "房间 / 保皇"
                  : page.kind === "gouji"
                    ? "房间 / 够级"
                  : page.kind === "guandan"
                    ? "房间 / 掼蛋"
                  : page.kind === "doudizhu"
                    ? "房间 / 斗地主"
                  : page.kind === "eightball"
                    ? "台球 / 中式黑八"
                  : page.kind === "preview"
                    ? `房间 / ${previewGame?.label ?? "即将推出"}`
                    : page.kind === "profile"
                      ? "玩家库 / 个人档案"
                      : "朋友之间的游戏记录"}
          </span>
          <span className="local-status">
            <span className="local-dot" /> {page.kind === "eightball" ? "黑八记录仅保存在本机" : busy ? "正在保存到云端…" : refreshing ? "正在读取云端…" : "云端数据已连接"}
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
            {hasPending && <button onClick={retryPending}>重试同一请求</button>}
            <button aria-label="关闭提示" onClick={() => setMessage("")}>
              ×
            </button>
          </div>
        )}
        {page.kind === "settings" && <DataManagement api={api} onImported={refresh} onSessionExpired={expired} onLock={setImportLocked} />}
        {page.kind === "catalog" && <GameCatalogPage expanded={expandedCategories}
          onToggle={toggleCategory}
          onSelect={game => game.id === "baohuang"
            ? go({ kind: "baohuang" })
            : game.id === "gouji"
              ? go({ kind: "gouji" })
            : game.id === "guandan"
              ? go({ kind: "guandan" })
            : game.id === "doudizhu"
              ? go({ kind: "doudizhu" })
            : game.id === "eightball"
              ? go({ kind: "eightball" })
              : go({ kind: "preview", gameId: game.id })} />}
        {page.kind === "gouji" && <GoujiApp api={api} act={act} onBack={() => go({ kind: "catalog" })}
          onImported={refresh} />}
        {page.kind === "guandan" && <GuandanApp api={api} act={act} onBack={() => go({ kind: "catalog" })} />}
        {page.kind === "doudizhu" && <DoudizhuApp api={api} act={act} onBack={() => go({ kind: "catalog" })} />}
        {page.kind === "eightball" && <EightBallApp players={db.players} onBack={() => go({ kind: "catalog" })} />}
        {page.kind === "preview" && previewGame && <GamePreviewPage game={previewGame}
          onBack={() => go({ kind: "catalog" })} />}
        {page.kind === "baohuang" && (
          <>
            <button type="button" className="text-button back" onClick={() => go({ kind: "catalog" })}>
              ← 返回游戏分类
            </button>
            <div className="page-heading">
              <div>
                <div className="eyebrow">LET’S PLAY TOGETHER</div>
                <h1>保皇</h1>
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
            api={api}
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
            <button type="button" className="text-button back" onClick={() => go({ kind: "baohuang" })}>
              ← 返回保皇
            </button>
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
          <div className="page-heading"><div><h1>归档房间</h1><p>全部数据与个人战绩保留，可随时取消归档。</p></div><button onClick={() => go({ kind:"baohuang" })}>返回常用房间</button></div>
          {archivedRooms.length ? <div className="room-grid">{[...archivedRooms].reverse().map(roomCard)}</div> : <Empty title="暂无归档房间">已结束的房间可以归档到这里。</Empty>}
        </>}
        {page.kind === "room" && !room && <Empty title="房间不存在或已永久删除">
          请返回保皇首页读取最新房间列表。<button type="button" onClick={() => go({ kind: "baohuang" })}>返回保皇</button>
        </Empty>}
        {room && <RoomPage room={room} rounds={roomRounds(room.id)} playerName={playerName}
          allPlayers={allPlayers} showHistory={showHistory}
          onBack={() => go({ kind: "baohuang" })}
          onAction={kind => setDialog({ kind, roomId: room.id })}
          onToggleStatus={() => void act("room.setStatus", { roomId: room.id,
            status: room.status === "active" ? "paused" : "active" })}
          onAllPlayersChange={setAllPlayers} onToggleHistory={() => setShowHistory(!showHistory)}
          leaderboard={ranking(roomRounds(room.id), allPlayers || room.status === "ended"
            ? [...new Set(room.memberships.flatMap(m => m.playerIds))] : room.currentPlayerIds)}
          history={history(showHistory ? roomRounds(room.id) : roomRounds(room.id).slice(-3))}
          management={room.status === "ended" && <section className="panel ended-room-management"><h2>已结束房间管理</h2>
              <RoomRename key={`${room.id}:${room.name}`} room={room} onSave={async name => (await act("room.rename",{ roomId:room.id,name },"房间名称已保存")).ok} />
              <div className="room-management-actions">
                <button disabled={busy || refreshing || stale || hasPending} onClick={() => void act("room.archive",{ roomId:room.id,archived:!room.archivedAt },room.archivedAt ? "已取消归档" : "房间已归档")}>{room.archivedAt ? "取消归档" : "归档房间"}</button>
                <button className="danger" disabled={busy || refreshing || stale || hasPending} onClick={() => setDeletingRoom(room.id)}>永久删除房间</button>
              </div>
            </section>}
        />}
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
          <span>CLOUD / v1.7.0</span>
        </footer>
      </main>
      {modal}
      {deletingRoom && <RoomDeleteDialog api={api} roomId={deletingRoom} onClose={() => setDeletingRoom(undefined)} onLock={setImportLocked} onSessionExpired={expired}
        onDeleted={async () => { const ok = await refresh(); setPage({ kind:"baohuang" }); return ok; }} />}
    </div>
  );
}
