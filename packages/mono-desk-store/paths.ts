/**
 * Where the desk database lives: `$XDG_DATA_HOME/mono-desk/desk.db` when
 * `XDG_DATA_HOME` is an absolute path, else `~/.local/share/mono-desk/desk.db`.
 * Data, not config, so it sits beside the config tree, not in it.
 */

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export const DESK_DIR_NAME = "mono-desk";
export const DESK_FILE_NAME = "desk.db";

/** The default database path for the current environment. */
export function defaultDeskPath(env: NodeJS.ProcessEnv = process.env): string {
	const xdg = env.XDG_DATA_HOME?.trim();
	const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share");
	return join(base, DESK_DIR_NAME, DESK_FILE_NAME);
}
