import { useState, type ReactNode } from "react";
import type { Mode, Room, Round } from "../core/types";
import { Modal, timeLabel } from "../../../shared/ui";
import { rankingRounds } from "../core/rankings";
import { statistics } from "../core/statistics";
import { MatchLeaderboard } from "../../../modules/match-leaderboard/MatchLeaderboard";
import { statusNames } from "../../../modules/rooms/presentation";

const modeName = (mode: Mode) => mode === "standard" ? "标准计分" : "综合计分";

export function RoomPage({ room, rounds, playerName, allPlayers, showHistory,
  onBack, onAction, onToggleStatus, onAllPlayersChange, onToggleHistory,
  leaderboard, history, management,
}: {
  room: Room;
  rounds: Round[];
  playerName: (id: string) => string;
  allPlayers: boolean;
  showHistory: boolean;
  onBack: () => void;
  onAction: (kind: "round" | "members" | "settings" | "end") => void;
  onToggleStatus: () => void;
  onAllPlayersChange: (value: boolean) => void;
  onToggleHistory: () => void;
  leaderboard: ReactNode;
  history: ReactNode;
  management: ReactNode;
}) {
  const [showMatchRanking, setShowMatchRanking] = useState(false);
  const effective = rankingRounds(rounds).filter(r => r.playerIds.length === 5 &&
    new Set(r.playerIds).size === 5 && r.playerIds.includes(r.emperorId) && r.playerIds.includes(r.guardId) &&
    r.playerIds.every(id => Number.isFinite(r.finalScores[id])));
  const matchRows = statistics(effective, [...new Set(effective.flatMap(r => r.playerIds))]);
  return (
    <>
      <button
        className="text-button back"
        onClick={onBack}
      >
        ← 返回保皇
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
          onClick={() => onAction("round")}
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
              {rounds.filter((r) => !r.revokedAt).length}{" "}
              局有效对局。下方展示全部参与者最终战绩，历史纠错会同步更新结算。
            </p>
          </div>
        </div>
      )}
      {room.archivedAt && <p className="notice">此房间已归档，所有战绩仍计入个人统计。</p>}
      {management}
      {room.status === "paused" && (
        <div className="notice warning">
          房间已暂停。恢复后可以继续记录新对局。
        </div>
      )}
      <div className="room-toolbar">
        <span>
          <strong>
            {rounds.filter((r) => !r.revokedAt).length}
          </strong>{" "}
          局已完成
        </span>
        <div>
          <button onClick={() => setShowMatchRanking(true)}>本场排行榜</button>
          {room.status !== "ended" && (
            <>
              <button
                onClick={() =>
                  onAction("members")
                }
              >
                更换玩家
              </button>
              <button
                onClick={() =>
                  onAction("settings")
                }
              >
                房间设置
              </button>
              <button
                onClick={() =>
                  onToggleStatus()
                }
              >
                {room.status === "active" ? "暂停房间" : "恢复游戏"}
              </button>
              <button
                className="text-button danger"
                onClick={() =>
                  onAction("end")
                }
              >
                结束房间
              </button>
            </>
          )}
        </div>
      </div>
      {showMatchRanking && <Modal title="本场排行榜" onClose={() => setShowMatchRanking(false)} wide>
        <MatchLeaderboard rows={matchRows} name={playerName} />
      </Modal>}
      <section className="panel">
        <div className="section-title panel-header">
          <h2>积分榜</h2>
          <div className="segmented">
            <button
              className={
                !allPlayers && room.status !== "ended" ? "selected" : ""
              }
              onClick={() => onAllPlayersChange(false)}
              disabled={room.status === "ended"}
            >
              当前玩家
            </button>
            <button
              className={
                allPlayers || room.status === "ended" ? "selected" : ""
              }
              onClick={() => onAllPlayersChange(true)}
            >
              全部参与者
            </button>
          </div>
        </div>
        {leaderboard}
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
          <span className="count">{rounds.length}</span>
        </h2>
        <button
          className="text-button"
          onClick={onToggleHistory}
        >
          {showHistory ? "收起历史" : "查看历史对局 ↓"}
        </button>
      </div>
      {history}
    </>
  );
}
