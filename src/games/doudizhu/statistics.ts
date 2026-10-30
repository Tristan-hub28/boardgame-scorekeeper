import type { PlayerStats } from "./core";
import type { DoudizhuRoom } from "./model";

export function doudizhuStatistics(rooms: readonly DoudizhuRoom[]): PlayerStats[] {
  const rows = new Map<string, PlayerStats>();
  for (const room of rooms) for (const current of room.result.stats) {
    const row = rows.get(current.playerId) ?? { playerId: current.playerId, played: 0, wins: 0,
      losses: 0, landlordWins: 0, farmerWins: 0, points: 0, winRate: 0 };
    row.played += current.played; row.wins += current.wins; row.losses += current.losses;
    row.landlordWins += current.landlordWins; row.farmerWins += current.farmerWins; row.points += current.points;
    row.winRate = row.played ? row.wins / row.played : 0;
    rows.set(row.playerId, row);
  }
  return [...rows.values()];
}
