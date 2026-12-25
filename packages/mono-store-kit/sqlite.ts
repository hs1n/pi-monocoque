/**
 * Loads Node's built-in `node:sqlite`, so a store needs no third-party
 * dependency. The module exists unflagged only in newer Node 22 releases, so it
 * is imported on demand and a missing module becomes one clear error naming the
 * consumer package instead of a failed extension load. Node prints an
 * `ExperimentalWarning` the first time the module loads; inside Pi's TUI that
 * stray stderr line can break the screen, so exactly that warning is dropped
 * while the import runs and every other warning passes through.
 */

type SqliteModule = typeof import("node:sqlite");

/** The message a store exposes as `SQLITE_UNAVAILABLE` for its own package name. */
export function sqliteUnavailableMessage(packageName: string): string {
	return `${packageName} needs Node's built-in node:sqlite with busy-timeout support (Node 22.16 or newer; Pi itself needs 22.19)`;
}

let loaded: Promise<SqliteModule> | undefined;

function isSqliteExperimentalWarning(warning: unknown, type: unknown): boolean {
	const name = typeof type === "string" ? type : warning instanceof Error ? warning.name : undefined;
	const text = warning instanceof Error ? warning.message : String(warning);
	return name === "ExperimentalWarning" && /sqlite/i.test(text);
}

/** `node:sqlite`, loaded once per process. Rejects with a message naming `packageName` when Node lacks it. */
export function loadSqlite(packageName: string): Promise<SqliteModule> {
	loaded ??= (async () => {
		const emitWarning = process.emitWarning;
		const filtered = ((warning: string | Error, ...rest: unknown[]) => {
			const type = typeof rest[0] === "object" && rest[0] !== null ? (rest[0] as { type?: unknown }).type : rest[0];
			if (isSqliteExperimentalWarning(warning, type)) return;
			(emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
		}) as typeof process.emitWarning;
		process.emitWarning = filtered;
		try {
			return await import("node:sqlite");
		} catch (cause) {
			loaded = undefined;
			throw new Error(sqliteUnavailableMessage(packageName), { cause });
		} finally {
			// Undo only this patch: another extension may have wrapped it meanwhile.
			if (process.emitWarning === filtered) process.emitWarning = emitWarning;
		}
	})();
	return loaded;
}

/** Test hook: forget the cached import so the next call imports again. */
export function __resetSqliteLoader(): void {
	loaded = undefined;
}
