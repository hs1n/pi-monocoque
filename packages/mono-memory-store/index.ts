import { loadSqlite as loadStoreSqlite, sqliteUnavailableMessage } from "@hs1n/mono-store-kit";

export { BUSY_TIMEOUT_MS, clean } from "@hs1n/mono-store-kit";
export {
	DEFAULT_LIMIT,
	DEFAULT_TTL_MS,
	defaultMemoryPath,
	LIMITS,
	MAX_ENTRIES,
	MAX_LIMIT,
	MAX_TTL_MS,
	MEMORY_DIR_NAME,
	MEMORY_FILE_NAME,
	type MemoryAgentStore,
	type MemoryEntry,
	MemoryError,
	type MemoryFilter,
	type MemoryKind,
	MemoryStore,
	type MemoryUserStore,
	type NewMemoryEntry,
	type OpenMemoryOptions,
	openMemory,
	type PruneResult,
} from "./store.js";

const PACKAGE_NAME = "mono-memory-store";

export const SQLITE_UNAVAILABLE = sqliteUnavailableMessage(PACKAGE_NAME);

/** `node:sqlite`, loaded once per process for this package. */
export function loadSqlite() {
	return loadStoreSqlite(PACKAGE_NAME);
}
