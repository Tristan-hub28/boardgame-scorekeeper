import type { Database, Round } from "../../../domain/types";
import { statistics } from "../core/statistics";
import { Avatar, Score } from "../../../shared/ui";
export function Leaderboard({
  db,
  rounds,
  ids,
  onProfile,
}: {
  db: Database;
  rounds: Round[];
  ids: string[];
  onProfile: (id: string) => void;
}) {
  const playerName = (id: string) =>
    db.players.find((p) => p.id === id)?.name ?? "未知玩家";
  return (
    <div className="table-scroll">
      <table className="leaderboard">
        <thead>
          <tr>
            <th>玩家</th>
            <th>累计积分</th>
            <th>胜</th>
            <th>负</th>
            <th>平</th>
            <th>胜率</th>
          </tr>
        </thead>
        <tbody>
          {statistics(rounds, ids).map((s, i) => (
            <tr key={s.playerId}>
              <td>
                <button
                  className="player-link"
                  onClick={() => onProfile(s.playerId)}
                >
                  <span className="rank-number">{i + 1}</span>
                  <Avatar
                    name={playerName(s.playerId)}
                    index={db.players.findIndex((p) => p.id === s.playerId)}
                  />
                  <span>{playerName(s.playerId)}</span>
                </button>
              </td>
              <td>
                <Score value={s.points} />
              </td>
              <td>{s.wins}</td>
              <td>{s.losses}</td>
              <td>{s.draws}</td>
              <td>{s.winRate}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
