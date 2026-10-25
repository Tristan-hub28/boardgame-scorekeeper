// Compatibility entry for existing tests and callers.
export { getPool } from "./postgres/pool";
export type { DbClient } from "./postgres/pool";
export { transaction } from "./postgres/transaction";
export { loadDatabase, saveChanges } from "./postgres/scorekeeper";
