import type { GuandanRoom } from "./model";
export interface PlayerStats { playerId: string; matches: number; wins: number; draws: number; losses: number;
  upgrades: number; passAs: number; matchPoints: number; differencePoints: number; }

// Only completed matches count as wins/draws/losses. Levels stay scoped to the room/team.
export function guandanStatistics(rooms: readonly GuandanRoom[]): PlayerStats[] {
  const stats = new Map<string, PlayerStats>();
  for (const room of rooms) for (const [index, id] of room.lineup.entries()) {
    const team = index < 2 ? 0 : 1, code = team === 0 ? "a" : "b";
    const row = stats.get(id) ?? { playerId: id, matches: 0, wins: 0, draws: 0, losses: 0,
      upgrades: 0, passAs: 0, matchPoints: 0, differencePoints: 0 };
    row.upgrades += room.result.totalUpgrades[team];
    row.passAs += room.result.passACount[team];
    if (room.result.finished) {
      row.matches++;
      if (room.result.winner === "draw") row.draws++;
      else if (room.result.winner === code) row.wins++;
      else row.losses++;
      row.matchPoints += room.result.matchPoints?.[team] ?? 0;
      row.differencePoints += room.result.differencePoints?.[team] ?? 0;
    }
    stats.set(id, row);
  }
  return [...stats.values()];
}
