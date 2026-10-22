import type { Outcome } from "./types";

// User-confirmed solo rule, independent of the normal 20-combination table.
export function judgeSolo(rank: number): Outcome {
  if (!Number.isInteger(rank) || rank < 1 || rank > 5)
    throw new Error("独保名次必须为第 1–5 名");
  return rank === 1 ? "royal" : rank === 2 ? "draw" : "civilian";
}

export const soloOutcomeNames: Record<Outcome, string> = {
  royal: "独保胜",
  draw: "独保平",
  civilian: "独保负",
};
