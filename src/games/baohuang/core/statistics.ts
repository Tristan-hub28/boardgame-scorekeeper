import { roundPoints } from "./rules";
import type { Round, Stats } from "./types";

export function statistics(rounds: Round[], ids: string[]): Stats[] {
  return [...new Set(ids)]
    .map((playerId) => {
      const s: Stats = {
        playerId,
        played: 0,
        points: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        winRate: 0,
      };
      for (const r of rounds) {
        if (r.revokedAt || !r.playerIds.includes(playerId)) continue;
        s.played++;
        s.points = roundPoints(s.points + r.finalScores[playerId]);
        if (r.outcome === "draw") s.draws++;
        else if (
          (r.emperorId === playerId || r.guardId === playerId) ===
          (r.outcome === "royal")
        )
          s.wins++;
        else s.losses++;
      }
      s.winRate = s.played ? Math.round(((s.wins + s.draws * .5) / s.played) * 100) : 0;
      return s;
    })
    .sort((a, b) => b.points - a.points || b.wins - a.wins);
}
