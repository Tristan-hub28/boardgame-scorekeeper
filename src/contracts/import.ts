import type { Backup } from "./backup";

export type ImportKind = "player" | "scheme" | "room" | "membership" | "config" | "round";
export type ImportChoice = "keep" | "replace" | "skip" | "add";
export type ImportChoices = Partial<Record<string, ImportChoice>>;
export type ImportStatus = "new" | "duplicate" | "conflict" | "suspected";
export interface ImportItem {
  key: string; kind: ImportKind; label: string; status: ImportStatus;
  choice: ImportChoice | "review"; canReplace: boolean; reason?: string;
  candidates: { key: string; label: string }[];
  differences: { field: string; cloud: unknown; backup: unknown }[];
  moreDifferences: number;
}
export interface ImportPreview {
  revision: number;
  items: ImportItem[];
  counts: Record<ImportStatus, number>;
  changes: { added: number; replaced: number; kept: number; skipped: number; duplicate: number };
  blockers: string[];
  pointChanges: { playerId: string; name: string; before: number; after: number }[];
}
export interface ImportRequest { backup: unknown; choices: ImportChoices; expectedRevision: number; }
export interface CommitImportRequest extends ImportRequest { requestId: string; token: string; }
export interface PreparedImport { preview: ImportPreview; backup: Backup; token: string; expiresAt: string; }
export interface ImportReport {
  requestId: string; revision: number; committedAt: string; replayed?: boolean;
  counts: ImportPreview["counts"]; changes: ImportPreview["changes"];
  items: { key: string; label: string; status: string; decision: string }[];
}
