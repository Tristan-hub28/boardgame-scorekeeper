import { statistics } from "./statistics";
import type { Round, Stats } from "./types";

export type RankingKind = "points" | "winRate" | "emperorCount" | "guardCount";
export interface RankingEntry extends Stats {
  emperorCount: number;
  guardCount: number;
  rank: number;
}
const monthFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
});

export function rankingMonth(at: string | Date): string {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = monthFormatter.formatToParts(date);
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}

export function rankingRounds(rounds: Round[], month?: string): Round[] {
  return rounds.filter(
    (r) =>
      r.gameType === "baohuang" &&
      !r.revokedAt &&
      (!month || rankingMonth(r.createdAt) === month),
  );
}

// Recompute from original, effective rounds: no independently accumulated ranking totals.
export function rankPlayers(
  rounds: Round[],
  kind: RankingKind,
  month?: string,
): RankingEntry[] {
  const effective = rankingRounds(rounds, month);
  const ids = [...new Set(effective.flatMap((r) => r.playerIds))];
  const roles = new Map(
    ids.map((id) => [id, { emperorCount: 0, guardCount: 0 }]),
  );
  for (const r of effective) {
    roles.get(r.emperorId)!.emperorCount++;
    // In solo play guardId repeats emperorId as a wire sentinel; no guard took part.
    if (r.guardId !== r.emperorId) roles.get(r.guardId)!.guardCount++;
  }
  const rows: RankingEntry[] = statistics(effective, ids).map((s) => ({
    ...s,
    ...roles.get(s.playerId)!,
    rank: 0,
  }));
  const compare = (a: RankingEntry, b: RankingEntry) =>
    kind === "winRate"
      ? (2 * b.wins + b.draws) * a.played - (2 * a.wins + a.draws) * b.played
      : b[kind] - a[kind];
  rows.sort(
    (a, b) =>
      compare(a, b) ||
      b.played - a.played ||
      a.playerId.localeCompare(b.playerId),
  );
  rows.forEach((row, i) => {
    row.rank =
      i > 0 && compare(row, rows[i - 1]) === 0 ? rows[i - 1].rank : i + 1;
  });
  return rows;
}
