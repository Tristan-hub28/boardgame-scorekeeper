import { useState } from "react";
import {
  rankPlayers,
  rankingMonth,
  rankingRounds,
  type RankingEntry,
  type RankingKind,
} from "../core/rankings";
import type { Database } from "../../../domain/types";
import { Avatar, Empty, Score } from "../../../shared/ui";
import "./rankings.css";

const boards: {
  kind: RankingKind;
  title: string;
  metric: string;
  icon: string;
  description: string;
}[] = [
  {
    kind: "points",
    title: "积分排行",
    metric: "累计积分",
    icon: "Σ",
    description: "每一分，都算数",
  },
  {
    kind: "winRate",
    title: "胜率排行",
    metric: "胜率",
    icon: "%",
    description: "胜利，也看实力",
  },
  {
    kind: "emperorCount",
    title: "登基排行",
    metric: "当皇帝次数",
    icon: "♔",
    description: "谁是常驻皇帝",
  },
  {
    kind: "guardCount",
    title: "忠诚排行",
    metric: "当侍卫次数",
    icon: "♧",
    description: "谁是忠诚侍卫",
  },
];
function metricText(row: RankingEntry, kind: RankingKind) {
  if (kind === "winRate")
    return `${((row.wins / row.played) * 100).toFixed(1)}%`;
  if (kind === "points") return `${row.points > 0 ? "+" : ""}${row.points}`;
  return `${row[kind]} 次`;
}

export function RankingsPage({
  db,
  onProfile,
}: {
  db: Database;
  onProfile: (id: string) => void;
}) {
  const [kind, setKind] = useState<RankingKind>("points");
  const [scope, setScope] = useState<"all" | "month">("all");
  const [month, setMonth] = useState(() => rankingMonth(new Date()));
  const selectedMonth = scope === "month" ? month : undefined;
  const rows = rankPlayers(db.rounds, kind, selectedMonth);
  const effective = rankingRounds(db.rounds, selectedMonth);
  const board = boards.find((b) => b.kind === kind)!;
  const playerName = (id: string) =>
    db.players.find((p) => p.id === id)?.name ?? "未知玩家";
  const periodLabel =
    scope === "all" ? "总榜" : `${month.replace("-", " 年 ")} 月榜`;
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">THE FRIENDS LEADERBOARD</div>
          <h1>排行榜</h1>
          <p>这一桌的高手，下一局的对手。</p>
        </div>
        <span className="badge blue">保皇 · 普通 / 独保</span>
      </div>
      <div className="ranking-filters">
        <div className="segmented" aria-label="榜单统计范围">
          <button
            className={scope === "all" ? "selected" : ""}
            aria-pressed={scope === "all"}
            onClick={() => setScope("all")}
          >
            总榜
          </button>
          <button
            className={scope === "month" ? "selected" : ""}
            aria-pressed={scope === "month"}
            onClick={() => setScope("month")}
          >
            月榜
          </button>
        </div>
        {scope === "month" && (
          <label className="ranking-month">
            统计月份
            <input
              type="month"
              aria-label="统计月份"
              required
              value={month}
              onChange={(e) => {
                if (/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value))
                  setMonth(e.target.value);
              }}
            />
          </label>
        )}
        <span className="hint">
          {rows.length} 位玩家 · {effective.length} 局有效对局 ·{" "}
          {new Set(effective.map((r) => r.roomId)).size} 个房间
        </span>
      </div>
      <div className="ranking-categories" aria-label="排行榜类型">
        {boards.map((b) => (
          <button
            key={b.kind}
            aria-pressed={kind === b.kind}
            className={`ranking-category ${kind === b.kind ? "selected" : ""}`}
            onClick={() => setKind(b.kind)}
          >
            <span className="ranking-category-icon" aria-hidden="true">
              {b.icon}
            </span>
            <strong>{b.title}</strong>
            <small>{b.description}</small>
          </button>
        ))}
      </div>
      <section
        className="panel rankings-panel"
        aria-label={`${periodLabel} · ${board.title}`}
      >
        <div className="section-title panel-header">
          <div>
            <h2>{board.title}</h2>
            <p className="hint">{periodLabel} · 跨本浏览器所有房间</p>
          </div>
          <span className="badge">{board.metric}</span>
        </div>
        {rows.length ? (
          <div className="table-scroll">
            <table className="leaderboard global-leaderboard">
              <thead>
                <tr>
                  <th>名次 / 玩家</th>
                  <th>{board.metric}</th>
                  <th>参与局数</th>
                  <th>胜 / 负 / 平</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.playerId} data-player-id={row.playerId}>
                    <td>
                      <button
                        className="player-link"
                        onClick={() => onProfile(row.playerId)}
                      >
                        <span
                          className={`global-rank place-${row.rank <= 3 ? row.rank : "rest"}`}
                        >
                          {row.rank}
                        </span>
                        <Avatar
                          name={playerName(row.playerId)}
                          index={db.players.findIndex(
                            (p) => p.id === row.playerId,
                          )}
                        />
                        <span className="ranked-player-name">
                          {playerName(row.playerId)}
                          {db.players.find((p) => p.id === row.playerId)
                            ?.active === false && <small>已停用</small>}
                        </span>
                      </button>
                    </td>
                    <td className="ranking-value">
                      {kind === "points" ? (
                        <Score value={row.points} />
                      ) : (
                        metricText(row, kind)
                      )}
                    </td>
                    <td>{row.played}</td>
                    <td>
                      {row.wins} / {row.losses} / {row.draws}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={
              scope === "month" ? "这个月还没有有效对局" : "排行榜等待第一局"
            }
          >
            {scope === "month"
              ? "换个月份看看，或记录新的一局。"
              : "完成一局后，参与玩家会自动进入四种榜单。"}
          </Empty>
        )}
        <p className="table-note">
          同分并列；胜率按实际比例排名，显示保留一位小数。未参与所选范围对局的玩家不入榜。
        </p>
      </section>
      <details className="ranking-rules" open>
        <summary>统计说明</summary>
        <p>
          积分使用最终得分；胜率 = 胜局 ÷
          参与局数（含平局），不设最低局数，可结合参与局数参考。
        </p>
        <p>
          登基记录当皇帝的次数，忠诚记录当侍卫的次数，均与胜负无关。独保两项各计一次，参与局数只计一次。
        </p>
        <p>
          月榜按对局创建时间划分，采用北京时间（UTC+8）；历史修改不改变所属月份。撤销的对局不计入，修改和撤销后自动重新计算。已停用玩家的有效战绩保留。
        </p>
        <p>
          不同积分方案的最终分直接累计。仅统计当前浏览器已保存的战绩，尚未跨设备同步。
        </p>
      </details>
    </>
  );
}
