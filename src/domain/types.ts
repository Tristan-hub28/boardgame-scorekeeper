export type GameType = "baohuang";
export type Role = "emperor" | "guard" | "civilian";
export type Outcome = "royal" | "draw" | "civilian";
export type RuleVersion = 1 | 2;
export type Mode = "standard" | "combined";
export type SoloRole = "emperor" | "civilian";
export interface SoloScoring {
  base: Record<Outcome, Record<SoloRole, number>>;
  adjustments: Record<SoloRole, number>;
}
export interface Player {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
}
export interface Scheme {
  id: string;
  version: number;
  name: string;
  gameType: GameType;
  createdAt: string;
  base: Record<Outcome, Record<Role, number>>;
  bonuses: number[];
  adjustments: Record<Role, number>;
  multiplier: number;
  // Absent in existing schemes: normal rounds remain valid; solo scoring is unavailable.
  solo?: SoloScoring;
}
export interface Membership {
  at: string;
  playerIds: string[];
}
export interface ConfigChange {
  at: string;
  scheme: Scheme;
  mode: Mode;
}
export interface Room {
  id: string;
  name: string;
  gameType: GameType;
  status: "active" | "paused" | "ended";
  createdAt: string;
  endedAt?: string;
  archivedAt?: string;
  currentPlayerIds: string[];
  memberships: Membership[];
  scheme: Scheme;
  mode: Mode;
  configHistory: ConfigChange[];
}
export interface RoundData {
  // Missing in V0.1/V0.2 snapshots; those records use version 1.
  ruleVersion?: RuleVersion;
  playerIds: string[];
  playerNames: Record<string, string>;
  emperorId: string;
  guardId: string;
  order: string[];
  outcome: Outcome;
  scheme: Scheme;
  mode: Mode;
  autoScores: Record<string, number>;
  finalScores: Record<string, number>;
  adjustmentReason: string;
}
export interface Round extends RoundData {
  id: string;
  roomId: string;
  gameType: GameType;
  number: number;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string;
  revokeReason?: string;
  revisions: { at: string; reason: string; previous: RoundData }[];
}
export interface Database {
  schemaVersion: 1;
  revision: number;
  players: Player[];
  rooms: Room[];
  rounds: Round[];
  schemes: Scheme[];
}
export interface Stats {
  playerId: string;
  points: number;
  played: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
}
