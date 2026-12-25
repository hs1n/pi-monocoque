/**
 * Where a store database lives: `$XDG_DATA_HOME/<dirName>/<fileName>` when
 * `XDG_DATA_HOME` is an absolute path, else `~/.local/share/<dirName>/<fileName>`.
 * Data, not config, so it sits beside the config tree, not in it.
 */

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export interface DefaultStorePathOptions {
	/** Folder under the data root, such as `mono-desk`. */
	dirName: string;
	/** Database file name inside the folder, such as `desk.db`. */
	fileName: string;
	/** Environment to read `XDG_DATA_HOME` from. Default: `process.env`. */
	env?: NodeJS.ProcessEnv;
}

/** The default database path for the current environment. */
export function defaultStorePath({ dirName, fileName, env = process.env }: DefaultStorePathOptions): string {
	const xdg = env.XDG_DATA_HOME?.trim();
	const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share");
	return join(base, dirName, fileName);
}
