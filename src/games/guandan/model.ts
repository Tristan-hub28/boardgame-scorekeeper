import type { Player } from "../../shared/model/player";
import type { Entry, MatchResult, Rules } from "./core";
export interface GuandanRoom {
  id: string; name: string; status: "active" | "paused" | "ended"; createdAt: string;
  lineup: [string, string, string, string]; initialLevels: [number, number];
  rules: Rules; ruleVersions: Rules[]; entries: Entry[]; result: MatchResult; finishedManually: boolean;
}
export interface GuandanData { revision: number; players: Player[]; rooms: GuandanRoom[]; }
