import type { Player } from "../../shared/model/player";
import type { Federation, GroupResult, RoundInput, RoundResult, Scheme } from "./core";

export interface GoujiLineup {
  version: number;
  groupNumber: number;
  changedAt: string;
  participants: RoundInput["participants"];
}
export interface GoujiRoom {
  id: string;
  name: string;
  status: "active" | "paused" | "ended";
  createdAt: string;
  endedAt?: string;
  scheme: Scheme;
  regularCount: number;
  lineups: GoujiLineup[];
}
export interface GoujiGroup {
  id: string;
  roomId: string;
  number: number;
  regularCount: number;
  scheme: Scheme;
  result: GroupResult;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  deleteReason?: string;
  revisions: { at: string; reason: string; previousRegularCount: number }[];
}
export interface GoujiRound {
  id: string;
  groupId: string;
  kind: "regular" | "extra";
  slot: number;
  lineupVersion: number;
  input: RoundInput;
  result: RoundResult;
  playerNames: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string;
  revokeReason?: string;
  excludedAt?: string;
  excludeReason?: string;
  rowVersion: number;
  revisions: { at: string; reason: string; previous: {
    input: RoundInput; result: RoundResult; playerNames: Record<string, string>;
  } }[];
}
export interface GoujiData {
  revision: number;
  players: Player[];
  schemes: Scheme[];
  rooms: GoujiRoom[];
  groups: GoujiGroup[];
  rounds: GoujiRound[];
}
export interface GoujiGroupPlayer {
  groupId: string;
  playerId: string;
  federation: Federation;
  outcome: "win" | "draw" | "loss";
}
