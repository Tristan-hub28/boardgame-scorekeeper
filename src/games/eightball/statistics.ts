import { winner, type EightBallData, type Format, type Match } from "./core";

export interface Standing {
  key: string; ids: string[]; matches: number; matchWins: number; framesWon: number; framesLost: number;
  streak: number; longestStreak: number; breaks?: number; breakWins?: number;
  breakRuns?: number; runOuts?: number; fouls?: number;
}
const blank = (ids: string[]): Standing => ({ key: ids.join("+"), ids, matches: 0, matchWins: 0,
  framesWon: 0, framesLost: 0, streak: 0, longestStreak: 0 });
function addKnown(row: Standing, field: "breaks" | "breakWins" | "breakRuns" | "runOuts" | "fouls", value: number) {
  row[field] = (row[field] ?? 0) + value;
}
export function standings(data: EightBallData, view: "singles" | "doubles" | "pairs"): Standing[] {
  const rows = new Map<string, Standing>();
  const get = (ids: string[]) => { const key = [...ids].sort().join("+");
    if (!rows.has(key)) rows.set(key, blank([...ids].sort())); return rows.get(key)!; };
  for (const session of data.sessions) for (const match of session.matches) {
    const matchWinner = winner(match);
    const format: Format = match.format === "doubles" ? "doubles" : "singles";
    if (view === "singles" && format !== "singles" || view !== "singles" && format !== "doubles") continue;
    for (const frame of match.frames) for (const side of [0, 1] as const) {
      const ids = frame.teams[side];
      const recipients = view === "pairs" ? [get(ids)] : ids.map(id => get([id]));
      for (const row of recipients) {
        if (frame.winner === side) { row.framesWon++; row.streak++; row.longestStreak = Math.max(row.longestStreak, row.streak); }
        else { row.framesLost++; row.streak = 0; }
        if (frame.breaker !== undefined) {
          const isBreaker = view === "pairs" ? ids.includes(frame.breaker) : row.ids.includes(frame.breaker);
          addKnown(row, "breaks", isBreaker ? 1 : 0);
          addKnown(row, "breakWins", isBreaker && frame.winner === side ? 1 : 0);
        }
        if (frame.breakRun !== undefined && (view === "pairs" || format === "singles" || row.ids.includes(frame.breaker ?? "")))
          addKnown(row, "breakRuns", frame.winner === side && frame.breakRun ? 1 : 0);
        if (frame.runOut !== undefined && (view === "pairs" || format === "singles"))
          addKnown(row, "runOuts", frame.winner === side && frame.runOut ? 1 : 0);
        if (frame.fouls !== undefined) addKnown(row, "fouls", row.ids.reduce((n, id) => n + (frame.fouls?.[id] ?? 0), 0));
      }
    }
    if (matchWinner === undefined || match.replaced) continue;
    for (const side of [0, 1] as const) {
      const recipients = view === "pairs" ? [get(match.teams[side])] : match.teams[side].map(id => get([id]));
      for (const row of recipients) { row.matches++; if (matchWinner === side) row.matchWins++; }
    }
  }
  return [...rows.values()].sort((a, b) => b.matchWins - a.matchWins || b.framesWon - a.framesWon);
}
