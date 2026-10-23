import { assertFive, calculate, validateScheme } from "../domain/rules";
import type { Database, RoundData } from "../domain/types";

// Validate references as well as shape before server data reaches the UI.
export function validateDatabase(db: Database): void {
  const check = (condition: unknown) => {
    if (!condition) throw new Error("Invalid database");
  };
  const text = (value: unknown) => typeof value === "string" && !!value.trim();
  const date = (value: unknown) =>
    text(value) && Number.isFinite(Date.parse(value as string));
  check(
    db.schemaVersion === 1 && Number.isInteger(db.revision) && db.revision >= 0,
  );
  for (const list of [db.players, db.rooms, db.rounds, db.schemes])
    check(Array.isArray(list));
  for (const list of [db.players, db.rooms, db.rounds]) {
    check(list.every((row) => text(row.id)));
    check(new Set(list.map((row) => row.id)).size === list.length);
  }
  const playerIds = new Set(db.players.map((p) => p.id));
  const roomIds = new Set(db.rooms.map((r) => r.id));
  const members = (ids: string[]) => {
    assertFive(ids);
    check(ids.every((id) => playerIds.has(id)));
  };
  for (const p of db.players)
    check(text(p.name) && typeof p.active === "boolean" && date(p.createdAt));
  for (const s of db.schemes) {
    validateScheme(s);
    check(date(s.createdAt));
  }
  check(
    new Set(db.schemes.map((s) => `${s.id}:${s.version}`)).size ===
      db.schemes.length,
  );
  for (const r of db.rooms) {
    check(
      text(r.name) &&
        r.gameType === "baohuang" &&
        ["active", "paused", "ended"].includes(r.status) &&
        date(r.createdAt),
    );
    check(r.status !== "ended" || date(r.endedAt));
    check(r.archivedAt === undefined || (r.status === "ended" && date(r.archivedAt) && r.archivedAt >= r.endedAt!));
    members(r.currentPlayerIds);
    validateScheme(r.scheme);
    check(["standard", "combined"].includes(r.mode));
    check(
      Array.isArray(r.memberships) &&
        r.memberships.length > 0 &&
        Array.isArray(r.configHistory) &&
        r.configHistory.length > 0,
    );
    for (const m of r.memberships) {
      members(m.playerIds);
      check(date(m.at));
    }
    for (const c of r.configHistory) {
      validateScheme(c.scheme);
      check(date(c.at) && ["standard", "combined"].includes(c.mode));
    }
  }
  const validateData = (r: RoundData) => {
    members(r.playerIds);
    const expected = calculate(
      r.playerIds,
      r.emperorId,
      r.guardId,
      r.order,
      r.scheme,
      r.mode,
      r.ruleVersion === undefined ? 1 : r.ruleVersion,
    );
    check(
      r.outcome === expected.outcome && typeof r.adjustmentReason === "string",
    );
    check(
      Object.keys(r.finalScores).length === 5 &&
        Object.keys(r.autoScores).length === 5,
    );
    for (const id of r.playerIds) {
      check(
        text(r.playerNames[id]) &&
          Number.isFinite(r.finalScores[id]) &&
          r.autoScores[id] === expected.autoScores[id],
      );
      if (r.finalScores[id] !== r.autoScores[id])
        check(text(r.adjustmentReason));
    }
  };
  check(
    new Set(db.rounds.map((r) => `${r.roomId}:${r.number}`)).size ===
      db.rounds.length,
  );
  for (const r of db.rounds) {
    check(
      roomIds.has(r.roomId) &&
        r.gameType === "baohuang" &&
        Number.isInteger(r.number) &&
        r.number > 0,
    );
    check(date(r.createdAt) && date(r.updatedAt) && Array.isArray(r.revisions));
    check(!r.revokedAt || (date(r.revokedAt) && text(r.revokeReason)));
    validateData(r);
    for (const revision of r.revisions) {
      check(date(revision.at) && text(revision.reason));
      validateData(revision.previous);
    }
  }
}
