import type { DbClient } from "./pool";
import { loadDatabase } from "./scorekeeper";
import { BACKUP_FORMAT, parseBackup, type Backup, type BackupReferences } from "../../src/modules/data-management/backup";

// Caller must provide one transaction/snapshot for both data and references.
export async function loadBackup(client: DbClient): Promise<Backup> {
  const data = await loadDatabase(client);
  const state = await client.query("select instance_id from public.scorekeeper_state where id=true");
  const rooms = await client.query("select id, current_membership_version, current_config_version from public.rooms where game_type='baohuang'");
  const rounds = await client.query("select id, membership_version, config_version, row_version from public.rounds");
  const players = await client.query("select round_id, round_version from public.round_players");
  const history = await client.query("select round_id, previous_version from public.round_revisions order by round_id, previous_version");
  const references: BackupReferences = { rooms: {}, rounds: {} };
  for (const r of rooms.rows) references.rooms[r.id] = { membershipVersion: r.current_membership_version, configVersion: r.current_config_version };
  for (const r of rounds.rows) {
    const versions = players.rows.filter(p => p.round_id === r.id).map(p => Number(p.round_version));
    if (versions.length !== 5 || new Set(versions).size !== 1) throw new Error("Inconsistent round participant versions");
    references.rounds[r.id] = { membershipVersion: r.membership_version, configVersion: r.config_version,
      rowVersion: Number(r.row_version), playerVersion: versions[0],
      previousVersions: history.rows.filter(h => h.round_id === r.id).map(h => Number(h.previous_version)) };
  }
  return parseBackup({ format: BACKUP_FORMAT, formatVersion: 2, exportedAt: new Date().toISOString(),
    sourceInstanceId: state.rows[0].instance_id, data, references }, false);
}
