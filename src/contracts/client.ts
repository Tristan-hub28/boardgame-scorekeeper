import type { Database } from "../domain/types";
import type { Session, Command, CommandResult } from "./api";
import type { ImportChoices, ImportPreview, CommitImportRequest, PreparedImport, ImportReport } from "./import";
import type { DeleteRoomInput, DeleteRoomPreview, DeleteRoomReport } from "./rooms";

// Feature capabilities, independent of Fetch, React, storage and server implementations.
export interface DataManagementApi {
  load(): Promise<Database>;
  exportData(): Promise<string>;
  exportFullData(): Promise<string>;
  previewFullRestore(backup: unknown, mode: "merge" | "overwrite"): Promise<import("../modules/data-management/full-backup").FullRestorePreview>;
  prepareFullRestore(backup: unknown, mode: "merge" | "overwrite"): Promise<import("../modules/data-management/full-backup").FullRestorePrepared>;
  commitFullRestore(backup: unknown, mode: "merge" | "overwrite", token: string, requestId: string): Promise<import("../modules/data-management/full-backup").FullRestoreReport>;
  fullRestoreResult(requestId: string): Promise<{ report: import("../modules/data-management/full-backup").FullRestoreReport | null }>;
  previewImport(backup: unknown, choices: ImportChoices, expectedRevision: number): Promise<ImportPreview>;
  prepareImport(backup: unknown, choices: ImportChoices, expectedRevision: number): Promise<PreparedImport>;
  commitImport(input: CommitImportRequest): Promise<ImportReport>;
  importResult(requestId: string): Promise<{ report: ImportReport | null }>;
}
export interface RoomManagementApi {
  previewRoomDelete(roomId: string): Promise<DeleteRoomPreview>;
  deleteRoom(input: DeleteRoomInput): Promise<DeleteRoomReport>;
  roomDeleteResult(requestId: string): Promise<{ report: DeleteRoomReport | null }>;
}
export interface ApplicationApi extends DataManagementApi, RoomManagementApi {
  session(): Promise<Session>;
  login(password: string): Promise<Session>;
  logout(): Promise<void>;
  command(action: Command["action"], payload: Command["payload"], expectedRevision: number, requestId: string): Promise<CommandResult>;
}
