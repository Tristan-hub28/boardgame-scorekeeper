import type { Database } from "../domain/types";

export interface RoomReference { membershipVersion: number; configVersion: number; }
export interface RoundReference extends RoomReference {
  rowVersion: number;
  playerVersion: number;
  previousVersions: number[];
}
export interface BackupReferences {
  rooms: Record<string, RoomReference>;
  rounds: Record<string, RoundReference>;
}
export interface Backup {
  format: "tongzhuo-scorekeeper-backup";
  formatVersion: 1 | 2;
  exportedAt: string;
  sourceInstanceId: string | null;
  data: Database;
  references: BackupReferences;
}
