export type Federation = "a" | "b";
export type Rank = 1 | 2 | 3 | 4 | 5 | 6;
export type OpeningMode = "personal" | "opponents";
export type TransferMode = "reward" | "transfer";
export type NegativeMode = "signed" | "positive";
export type TieMode = "draw" | "extra";

export interface Scheme {
  id: string;
  version: number;
  name: string;
  gameType: "gouji";
  createdAt: string;
  rankPoints: [number, number, number, number, number, number];
  openPoints: number;
  unopenedPoints: number;
  openingMode: OpeningMode;
  burnPoints: number;
  firstCounterBurnPoints: number;
  counterBurnIncrement: number;
  burnMode: TransferMode;
  muffPoints: number;
  muffMode: TransferMode;
  circlePoints: number;
  negativeMode: NegativeMode;
  tieMode: TieMode;
}

export interface Participant {
  playerId: string;
  federation: Federation;
}

export type Opening = "open" | "unopened";
export interface OpponentResult {
  aId: string;
  bId: string;
  outcome: "a" | "b" | "draw";
}
export type SpecialEvent =
  | { type: "burn"; playerId: string; counterLevel: number; targetId?: string }
  | { type: "muff"; playerId: string; targetId?: string }
  | { type: "muffled" | "unburn"; playerId: string }
  | { type: "adjustment"; playerId: string; points: number; reason: string };

export interface RoundInput {
  participants: [Participant, Participant, Participant, Participant, Participant, Participant];
  order: [string, string, string, string, string, string];
  openings: Record<string, Opening | undefined>;
  opponentResults?: OpponentResult[];
  events: SpecialEvent[];
}

export interface ScorePart {
  type: "rank" | "circle" | "opening" | "burn" | "muff" | "adjustment" | "transfer" | "positive-clamp";
  points: number;
  description: string;
}

export interface RoundResult {
  playerScores: Record<string, number>;
  federationScores: Record<Federation, number>;
  details: Record<string, ScorePart[]>;
  circleFederation?: Federation;
}

export interface GroupRound {
  id: string;
  kind: "regular" | "extra";
  slot: number;
  revoked: boolean;
  excluded?: boolean;
  input: RoundInput;
  result: RoundResult;
}

export interface GroupResult {
  status: "in-progress" | "settled";
  outcome: Federation | "draw" | null;
  federationScores: Record<Federation, number>;
  regularCompleted: number;
  extraCompleted: number;
  extraRecorded: number;
  players: { playerId: string; federation: Federation; outcome: "win" | "draw" | "loss" }[];
}
