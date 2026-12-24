/**
 * Where the memory database lives: `$XDG_DATA_HOME/mono-memory/memory.db` when
 * `XDG_DATA_HOME` is an absolute path, else `~/.local/share/mono-memory/memory.db`.
 * Data, not config, so it sits beside the config tree, not in it.
 */

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export const MEMORY_DIR_NAME = "mono-memory";
export const MEMORY_FILE_NAME = "memory.db";

/** The default database path for the current environment. */
export function defaultMemoryPath(env: NodeJS.ProcessEnv = process.env): string {
	const xdg = env.XDG_DATA_HOME?.trim();
	const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share");
	return join(base, MEMORY_DIR_NAME, MEMORY_FILE_NAME);
}
