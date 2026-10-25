// Legacy wire snapshot: preserve its shape until the data/API phase.
import type { Player } from "../shared/model/player";
import type { Room, Round, Scheme } from "../games/baohuang/core/types";
export type { Player } from "../shared/model/player";
export type * from "../games/baohuang/core/types";

export interface Database {
  schemaVersion: 1;
  revision: number;
  players: Player[];
  rooms: Room[];
  rounds: Round[];
  schemes: Scheme[];
}
