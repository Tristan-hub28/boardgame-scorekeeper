import type { DbClient } from "./postgres/pool";

// Only application data needed to rebuild rooms and scores. Sessions, secrets and
// request/audit logs deliberately stay out of portable backups.
export const FULL_BACKUP_TABLES = [
  "players", "scheme_versions", "gouji_scheme_versions", "rooms",
  "room_membership_versions", "room_config_versions", "rounds", "round_players", "round_revisions",
  "gouji_room_lineups", "gouji_lineup_players", "gouji_room_configs", "gouji_groups",
  "gouji_group_revisions", "gouji_rounds", "gouji_round_players", "gouji_round_revisions", "gouji_group_players",
  "guandan_room_configs", "guandan_rule_versions", "guandan_entries",
  "doudizhu_room_configs", "doudizhu_memberships", "doudizhu_rule_versions", "doudizhu_rounds",
] as const;
export type FullBackupTable = typeof FULL_BACKUP_TABLES[number];
export type RawBackup = Record<FullBackupTable, Record<string, unknown>[]>;

export async function loadRawBackup(client: DbClient): Promise<RawBackup> {
  const raw = {} as RawBackup;
  for (const table of FULL_BACKUP_TABLES) {
    // Names are constants in this module, never supplied by a request.
    raw[table] = (await client.query(`select * from public.${table}`)).rows.sort((a, b) => {
      const left = JSON.stringify(a), right = JSON.stringify(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
  return raw;
}
