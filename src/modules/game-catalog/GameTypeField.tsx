import { games, type CatalogGameId } from "./registry";

// The existing single-game field stays read-only. A multi-game selection flow
// needs its own feature approval; metadata registration alone does not add it.
export function GameTypeField({ gameId }: { gameId: CatalogGameId }) {
  return (
    <label>
      游戏类型
      <input value={games[gameId].roomTypeLabel} readOnly />
    </label>
  );
}
