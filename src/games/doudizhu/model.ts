import type { Player } from "../../shared/model/player";
import type { RoundEntry, Rules, replay } from "./core";

export interface DoudizhuRoom {
  id: string; name: string; status: "active" | "paused" | "ended"; createdAt: string;
  players: [string, string, string]; memberships: { version: number; players: [string, string, string]; at: string }[];
  rules: Rules; ruleVersions: Rules[]; entries: RoundEntry[]; result: ReturnType<typeof replay>;
}
export interface DoudizhuData { revision: number; players: Player[]; rooms: DoudizhuRoom[]; }
