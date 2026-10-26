import type { Database } from "../../domain/types";
import type { GoujiData } from "../../games/gouji/model";
import { settleGroup } from "../../games/gouji/core/rules";
import { rankingRounds } from "../../games/baohuang/core/rankings";

export interface RecordTotals {
  played: number;
  wins: number;
  draws: number;
  losses: number;
}
export interface PlayerStanding {
  playerId: string;
  baohuang: RecordTotals & { points: number; emperor: RecordTotals; guard: RecordTotals };
  gouji: RecordTotals & { points: number; playedRounds: number };
  combined: RecordTotals;
}
export interface TeamStanding extends RecordTotals {
  key: string;
  playerIds: [string, string, string];
}
export interface Ranked<T> { rank: number; value: T }
export interface RankingSnapshot {
  players: PlayerStanding[];
  teams: TeamStanding[];
  omittedBaohuangRounds: number;
  omittedGoujiGroups: number;
}

const emptyRecord = (): RecordTotals => ({ played: 0, wins: 0, draws: 0, losses: 0 });
const addOutcome = (record: RecordTotals, outcome: "win" | "draw" | "loss") => {
  record.played++;
  if (outcome === "win") record.wins++;
  else if (outcome === "draw") record.draws++;
  else record.losses++;
};
const cents = (value: number) => Math.round(value * 100);
const points = (value: number) => Math.round(value) / 100;
export const foldedWinRate = (record: RecordTotals): number | null => record.played
  ? (record.wins + record.draws * .5) / record.played * 100 : null;
// Compare exact fractions; display rounding must never create or remove a tie.
export const compareWinRate = (a: RecordTotals, b: RecordTotals) =>
  ((2 * b.wins + b.draws) * a.played) - ((2 * a.wins + a.draws) * b.played);
export function rankBy<T>(items: T[], compare: (a: T, b: T) => number, key: (item: T) => string): Ranked<T>[] {
  const sorted = [...items].sort((a, b) => compare(a, b) || key(a).localeCompare(key(b)));
  const ranked: Ranked<T>[] = [];
  sorted.forEach((value, index) => ranked.push({ value,
    rank: index > 0 && compare(value, sorted[index - 1]) === 0 ? ranked[index - 1].rank : index + 1 }));
  return ranked;
}

export function buildRankingSnapshot(db: Database, gouji: GoujiData): RankingSnapshot {
  const standings = new Map<string, PlayerStanding>();
  const get = (playerId: string) => {
    let row = standings.get(playerId);
    if (!row) {
      row = { playerId, baohuang: { ...emptyRecord(), points: 0,
        emperor: emptyRecord(), guard: emptyRecord() },
      gouji: { ...emptyRecord(), points: 0, playedRounds: 0 }, combined: emptyRecord() };
      standings.set(playerId, row);
    }
    return row;
  };
  const candidateBao = rankingRounds(db.rounds);
  let omittedBaohuangRounds = 0;
  for (const round of candidateBao) {
    if (!["royal", "civilian", "draw"].includes(round.outcome) || round.playerIds.length !== 5 ||
      new Set(round.playerIds).size !== 5 || !round.playerIds.includes(round.emperorId) ||
      !round.playerIds.includes(round.guardId) ||
      round.playerIds.some(id => !Number.isFinite(round.finalScores[id]))) {
      omittedBaohuangRounds++;
      continue;
    }
    for (const id of round.playerIds) {
      const row = get(id);
      row.baohuang.points = points(cents(row.baohuang.points) + cents(round.finalScores[id]));
      const royal = id === round.emperorId || (round.guardId !== round.emperorId && id === round.guardId);
      const outcome = round.outcome === "draw" ? "draw" :
        (round.outcome === "royal") === royal ? "win" : "loss";
      addOutcome(row.baohuang, outcome);
      addOutcome(row.combined, outcome);
      if (id === round.emperorId) addOutcome(row.baohuang.emperor, outcome);
      if (id === round.guardId && round.guardId !== round.emperorId)
        addOutcome(row.baohuang.guard, outcome);
    }
  }
  const activeGroups = new Map(gouji.groups.filter(group => !group.deletedAt).map(group => [group.id, group]));
  const roundsByGroup = new Map<string, typeof gouji.rounds>();
  for (const round of gouji.rounds) {
    if (!activeGroups.has(round.groupId) || round.revokedAt || round.excludedAt) continue;
    const groupRounds = roundsByGroup.get(round.groupId) ?? [];
    groupRounds.push(round);
    roundsByGroup.set(round.groupId, groupRounds);
    for (const participant of round.input.participants) {
      const row = get(participant.playerId);
      row.gouji.points = points(cents(row.gouji.points) + cents(round.result.playerScores[participant.playerId]));
      row.gouji.playedRounds++;
    }
  }
  const teams = new Map<string, TeamStanding>();
  let omittedGoujiGroups = 0;
  for (const group of activeGroups.values()) {
    const effective = roundsByGroup.get(group.id) ?? [];
    let current: ReturnType<typeof settleGroup>;
    try {
      current = settleGroup(effective.map(round => ({ ...round, revoked: false, excluded: false })),
        group.regularCount, group.scheme.tieMode);
    } catch { omittedGoujiGroups++; continue; }
    if (current.status !== "settled" || !current.outcome) continue;
    for (const participant of current.players) {
      const row = get(participant.playerId);
      addOutcome(row.gouji, participant.outcome);
      addOutcome(row.combined, participant.outcome);
    }
    for (const federation of ["a", "b"] as const) {
      const first = effective[0]?.input.participants.filter(p => p.federation === federation)
        .map(p => p.playerId).sort();
      if (!first || first.length !== 3 || new Set(first).size !== 3 ||
        !effective.every(round => {
          const ids = round.input.participants.filter(p => p.federation === federation).map(p => p.playerId).sort();
          return ids.length === 3 && ids.every((id, index) => id === first[index]);
        })) continue;
      const key = first.join("|");
      let team = teams.get(key);
      if (!team) {
        team = { key, playerIds: first as [string, string, string], ...emptyRecord() };
        teams.set(key, team);
      }
      addOutcome(team, current.outcome === "draw" ? "draw" :
        current.outcome === federation ? "win" : "loss");
    }
  }
  return { players: [...standings.values()], teams: [...teams.values()], omittedBaohuangRounds, omittedGoujiGroups };
}
