import { randomUUID } from "node:crypto";
import { addPlayer, createRoom, emptyDatabase, saveRound } from "../src/domain/store";
import { calculate } from "../src/domain/rules";
import { BACKUP_FORMAT, inferReferences, parseBackup, type Backup } from "../src/data/backup";
import type { Scheme } from "../src/domain/types";

export function importFixture(): Backup {
  const db = emptyDatabase();
  const ids = ["导入甲", "导入乙", "导入丙", "导入丁", "导入戊"].map(name => addPlayer(db,name).id);
  db.players.forEach(p => { p.createdAt = "2026-01-01T00:00:00.000Z"; });
  const s: Scheme = { id: randomUUID(), version: 1, name: "备份原始方案", gameType: "baohuang", createdAt: "2026-01-01T00:00:00.000Z",
    base: { royal: { emperor: 3, guard: 3, civilian: -2 }, draw: { emperor: 0, guard: 0, civilian: 0 }, civilian: { emperor: -3, guard: -3, civilian: 2 } },
    bonuses: [0,0,0,0,0], adjustments: { emperor: 0, guard: 0, civilian: 0 }, multiplier: 1 };
  db.schemes.push(s);
  const room = createRoom(db,"备份房间",ids,s,"standard");
  room.createdAt = "2026-01-02T00:00:00.000Z"; room.memberships[0].at = room.createdAt; room.configHistory[0].at = room.createdAt;
  const r = saveRound(db,room.id,{ emperorId: ids[0], guardId: ids[3], order: ids, adjustmentReason: "" });
  r.ruleVersion = 1;
  Object.assign(r,calculate(ids,ids[0],ids[3],ids,s,"standard",1));
  r.finalScores = { ...r.autoScores }; r.createdAt = "2026-01-03T00:00:00.000Z"; r.updatedAt = r.createdAt;
  return parseBackup({ format: BACKUP_FORMAT, formatVersion: 1, exportedAt: "2026-01-04T00:00:00.000Z", sourceInstanceId: randomUUID(), data: db, references: inferReferences(db) });
}
