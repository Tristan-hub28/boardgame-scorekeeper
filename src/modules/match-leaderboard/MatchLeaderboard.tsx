import { useState } from "react";

export interface MatchStanding {
  playerId: string;
  points: number | null;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  note?: string;
}

export function matchWinRate(row: MatchStanding): number | null {
  return row.played ? (row.wins + row.draws * .5) / row.played * 100 : null;
}

export function rankMatchStandings(rows: readonly MatchStanding[], mode: "points" | "rate") {
  const candidates = mode === "rate" ? rows.filter(row => row.played > 0) : [...rows];
  const compare = (a: MatchStanding, b: MatchStanding) => mode === "points"
    ? a.points === null && b.points === null ? 0 : a.points === null ? 1 : b.points === null ? -1 : b.points - a.points
    : (2 * b.wins + b.draws) * a.played - (2 * a.wins + a.draws) * b.played;
  const sorted = candidates.sort((a, b) => compare(a, b) || a.playerId.localeCompare(b.playerId));
  return sorted.map((row, index) => ({ row,
    rank: index && compare(row, sorted[index - 1]) === 0
      ? sorted.findIndex(previous => compare(previous, row) === 0) + 1 : index + 1 }));
}

export function MatchLeaderboard({ rows, name, title, noPoints = false }: {
  rows: readonly MatchStanding[]; name: (id: string) => string; title?: string; noPoints?: boolean;
}) {
  const [mode, setMode] = useState<"points" | "rate">(noPoints ? "rate" : "points");
  const effectiveMode = noPoints ? "rate" : mode;
  const ranked = rankMatchStandings(rows, effectiveMode);
  const waiting = effectiveMode === "rate" ? rows.filter(row => !row.played) : [];
  return <div className="match-leaderboard">
    <div className="section-title">{title && <h2>{title}</h2>}<div className="segmented">
      {!noPoints && <button type="button" className={effectiveMode === "points" ? "selected" : ""}
        onClick={() => setMode("points")}>按积分</button>}
      <button type="button" className={effectiveMode === "rate" ? "selected" : ""}
        onClick={() => setMode("rate")}>按胜率</button>
    </div></div>
    {!ranked.length && <p className="hint">暂无已确认的胜负成绩。</p>}
    <div className="match-rank-list">{ranked.map(({ row, rank }) => <article className="match-rank-card" key={row.playerId}>
      <strong className={rank <= 3 ? "match-rank-top" : ""}>#{rank}</strong>
      <div className="match-rank-person"><strong title={name(row.playerId)}>{name(row.playerId)}</strong>
        <small>{row.played} 场 · {row.wins} 胜 / {row.draws} 平 / {row.losses} 负</small>
        {row.note && <small>{row.note}</small>}</div>
      <div className="match-rank-values"><strong className={row.points !== null && row.points < 0 ? "negative" : ""}>
        {row.points === null ? "—" : row.points > 0 ? `+${row.points}` : row.points}</strong>
        <small>积分</small></div>
      <div className="match-rank-values"><strong>{row.played ? `${matchWinRate(row)!.toFixed(1)}%` : "—"}</strong>
        <small>折算胜率</small></div>
    </article>)}</div>
    {!!waiting.length && <div className="match-rank-waiting"><p className="hint">尚无有效胜负场次（不参与胜率排名）</p>
      <div className="match-rank-list">{waiting.map(row => <article className="match-rank-card" key={row.playerId}>
        <strong>—</strong><div className="match-rank-person"><strong title={name(row.playerId)}>{name(row.playerId)}</strong>
          <small>0 场 · 0 胜 / 0 平 / 0 负</small>{row.note && <small>{row.note}</small>}</div>
        <div className="match-rank-values"><strong>{row.points ?? "—"}</strong><small>积分</small></div>
        <div className="match-rank-values"><strong>—</strong><small>折算胜率</small></div>
      </article>)}</div></div>}
  </div>;
}
