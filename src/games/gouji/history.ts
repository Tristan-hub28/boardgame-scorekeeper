import type { GoujiData } from "./model";

export interface GoujiPlayerHistory {
  playerId: string;
  points: number;
  playedRounds: number;
  groups: number;
  wins: number;
  draws: number;
  losses: number;
}

// Personal history is derived from effective records. No ranking order or cache is produced.
export function goujiPlayerHistory(data: GoujiData, roomId?: string): GoujiPlayerHistory[] {
  const activeGroups = data.groups.filter(group => !group.deletedAt && (!roomId || group.roomId === roomId));
  const groupIds = new Set(activeGroups.map(group => group.id));
  const history = new Map<string, GoujiPlayerHistory>();
  const row = (playerId: string) => {
    let value = history.get(playerId);
    if (!value) {
      value = { playerId, points: 0, playedRounds: 0, groups: 0, wins: 0, draws: 0, losses: 0 };
      history.set(playerId, value);
    }
    return value;
  };
  for (const round of data.rounds) {
    if (round.revokedAt || round.excludedAt || !groupIds.has(round.groupId)) continue;
    for (const player of round.input.participants) {
      const value = row(player.playerId);
      value.points = Math.round((value.points + round.result.playerScores[player.playerId]) * 100) / 100;
      value.playedRounds++;
    }
  }
  for (const group of activeGroups) for (const player of group.result.players) {
    const value = row(player.playerId);
    value.groups++;
    if (player.outcome === "win") value.wins++;
    else if (player.outcome === "draw") value.draws++;
    else value.losses++;
  }
  return [...history.values()];
}
