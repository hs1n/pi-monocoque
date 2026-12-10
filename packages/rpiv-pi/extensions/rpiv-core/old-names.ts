/**
 * old-names — find config and project directories that still use the old
 * `rpiv` names. Since 4.0.0 nothing reads them, so the session-start notice
 * tells the user to rename each one. Never throws.
 */

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { configPath } from "@hs1n/rpiv-config";

/** Each old path that has no new counterpart, as `[old, new]`. */
export function findOldNamePaths(cwd: string, home = homedir()): Array<[string, string]> {
	const found: Array<[string, string]> = [];
	const add = (oldPath: string, newPath: string) => {
		if (existsSync(oldPath) && !existsSync(newPath)) found.push([oldPath, newPath]);
	};
	const configDirs = new Set([dirname(dirname(configPath("x"))), join(home, ".config")]);
	for (const dir of configDirs) {
		let names: string[];
		try {
			names = readdirSync(dir).filter((n) => n.startsWith("rpiv-"));
		} catch {
			continue;
		}
		for (const n of names) add(join(dir, n), join(dir, `mono-${n.slice("rpiv-".length)}`));
	}
	add(join(cwd, ".rpiv"), join(cwd, ".mono"));
	return found;
}

/** The notice lines: one `mv` command for each old path. */
export function formatOldNameNotice(paths: Array<[string, string]>): string[] {
	return [
		"Nothing reads these old rpiv paths since 4.0.0. Rename them:",
		...paths.map(([from, to]) => `  mv '${from}' '${to}'`),
	];
}
