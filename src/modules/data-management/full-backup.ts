import type { Backup } from "../../contracts/backup";
import type { GoujiData } from "../../games/gouji/model";
import type { GuandanData } from "../../games/guandan/model";
import type { DoudizhuData } from "../../games/doudizhu/model";
import type { RawBackup } from "../../../server/full-backup-tables";

export interface FullBackupData {
  baohuang: Backup;
  gouji: GoujiData;
  guandan: GuandanData;
  doudizhu: DoudizhuData;
}
export interface FullBackupCounts {
  rooms: number; players: number; rounds: number;
  games: { baohuang: number; gouji: number; guandan: number; doudizhu: number };
}
export interface FullBackup {
  format: "tongzhuo-full-backup"; formatVersion: 1; appVersion: string;
  createdAt: string; schemaVersions: string[]; counts: FullBackupCounts;
  sha256: string; data: FullBackupData; raw: RawBackup;
}
export interface FullRestorePreview {
  counts: FullBackupCounts; createdAt: string; mode: "merge" | "overwrite"; revision: number;
  duplicateRooms: number; newRooms: number; replaceRooms: number; removeRooms: number;
  newRounds: number; skippedRows: number; conflicts: string[]; beforeHash: string;
}
export interface FullRestorePrepared {
  preview: FullRestorePreview; token: string; expiresAt: string; before?: FullBackup;
}
export interface FullRestoreReport {
  requestId: string; mode: "merge" | "overwrite"; committedAt: string;
  roomsAdded: number; roomsReplaced: number; roomsRemoved: number; roundsAdded: number;
  inserted: Record<string, number>; revision: number; replayed?: boolean;
}
export function fullBackupCounts(data: FullBackupData): FullBackupCounts {
  const games = { baohuang: data.baohuang.data.rooms.length, gouji: data.gouji.rooms.length,
    guandan: data.guandan.rooms.length, doudizhu: data.doudizhu.rooms.length };
  const ids = new Set([
    ...data.baohuang.data.players.map(player => player.id), ...data.gouji.players.map(player => player.id),
    ...data.guandan.players.map(player => player.id), ...data.doudizhu.players.map(player => player.id),
  ]);
  return { rooms: Object.values(games).reduce((sum, count) => sum + count, 0), players: ids.size,
    rounds: data.baohuang.data.rounds.length + data.gouji.rounds.length +
      data.guandan.rooms.reduce((sum, room) => sum + room.entries.length, 0) +
      data.doudizhu.rooms.reduce((sum, room) => sum + room.entries.length, 0), games };
}
