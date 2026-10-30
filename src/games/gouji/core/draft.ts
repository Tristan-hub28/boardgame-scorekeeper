import { calculateRound } from "./rules";
import type { RoundInput, RoundResult, Scheme } from "./types";

// Preview each independent part with the production scorer. Neutral rank values and
// signed mode remove only the other part and the final positive-score clamp.
export function calculateDraftParts(input: RoundInput, scheme: Scheme): {
  rank: RoundResult | null; events: RoundResult;
} {
  const ids = input.participants.map(player => player.playerId);
  const placed = input.order.filter(Boolean);
  const completedOrder = [...placed, ...ids.filter(id => !placed.includes(id))] as RoundInput["order"];
  const neutralRanks: Scheme = { ...scheme, rankPoints: [0, 0, 0, 0, 0, 0], circlePoints: 0,
    negativeMode: "signed" };
  const availableB = input.participants.filter(player => player.federation === "b").map(player => player.playerId);
  const previewOpponents = input.participants.filter(player => player.federation === "a").map(player => {
    const recorded = input.opponentResults?.find(pair => pair.aId === player.playerId);
    const validChoice = recorded && availableB.includes(recorded.bId);
    const bId = validChoice ? recorded.bId : availableB[0];
    availableB.splice(availableB.indexOf(bId), 1);
    return { aId: player.playerId, bId,
      outcome: validChoice && ["a", "b", "draw"].includes(recorded.outcome) ? recorded.outcome : "draw" as const };
  });
  const eventInput: RoundInput = { ...input, order: completedOrder,
    ...(scheme.openingMode === "opponents" ? { opponentResults: previewOpponents } : {}) };
  const events = calculateRound(eventInput, neutralRanks);
  const rank = placed.length === 6 ? calculateRound({ ...input, openings: {}, events: [], opponentResults: undefined },
    { ...scheme, openingMode: "personal", negativeMode: "signed" }) : null;
  return { rank, events };
}
