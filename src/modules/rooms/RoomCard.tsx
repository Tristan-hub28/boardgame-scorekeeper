import { Avatar, timeLabel } from "../../shared/ui";
import { statusNames } from "./presentation";

// A display projection, not a game configuration or an authorization model.
export interface RoomSummary {
  id: string;
  name: string;
  gameType: string;
  status: keyof typeof statusNames;
  createdAt: string;
  archivedAt?: string;
}

export function RoomCard({ room: r, gameName, symbol, completedRounds: count, players, onOpen }: {
  room: RoomSummary;
  gameName: string;
  symbol: string;
  completedRounds: number;
  players: { id: string; name: string }[];
  onOpen: () => void;
}) {
  return (
    <button className="room-card" onClick={onOpen}>
      <div className="section-title">
        <span className="game-symbol">{symbol}</span>
        <span className={`status ${r.status}`}>{r.archivedAt ? "已归档 · " : ""}{statusNames[r.status]}</span>
      </div>
      <h3>{r.name}</h3>
      <p>
        {gameName} <span>·</span> {count} 局已完成
      </p>
      <div className="room-card-bottom">
        <div className="avatar-stack">
          {players.map((player, i) => (
            <Avatar key={player.id} name={player.name} index={i} />
          ))}
        </div>
        <span className="arrow">↗</span>
      </div>
      <small>{timeLabel(r.createdAt)}</small>
    </button>
  );
}
