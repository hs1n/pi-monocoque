/**
 * config — reads the bash guard settings from ~/.config/mono-bash-guard/config.json
 * (XDG-aware, with the one-way legacy fallback of @hs1n/rpiv-config). The file
 * is read fresh on each call; a value of the wrong type falls back to the
 * default. A file that exists but does not parse gives the strict value: no
 * push is allowed until the user fixes it. The pure parsing lives in
 * `@hs1n/mono-guard-rules`, so `mono-goal` parses the same file the same way.
 */

import { existsSync, statSync } from "node:fs";
import {
	type BashGuardConfig,
	DEFAULT_BASH_GUARD_CONFIG,
	malformedBashGuardConfigWarning,
	parseBashGuardConfig,
	STRICT_BASH_GUARD_CONFIG,
} from "@hs1n/mono-guard-rules";
import { configReadCandidates, isMalformedConfig, loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

export type { BashGuardConfig };

export const DEFAULT_CONFIG: BashGuardConfig = DEFAULT_BASH_GUARD_CONFIG;

/** `path@mtime` of each malformed file already warned about: the config is read on every tool call. */
const warnedMalformed = new Set<string>();

/** The guard's config file when it exists but does not parse: its settings then do not apply. */
export function malformedConfigPath(): string | undefined {
	const found = configReadCandidates("mono-bash-guard").find((path) => existsSync(path));
	return found !== undefined && isMalformedConfig(found) ? found : undefined;
}

function warnMalformedOnce(path: string): void {
	let version = path;
	try {
		version = `${path}@${statSync(path).mtimeMs}`;
	} catch {
		// unreadable stat: key by path alone
	}
	if (warnedMalformed.has(version)) return;
	warnedMalformed.add(version);
	console.warn(malformedBashGuardConfigWarning(path));
}

export function loadBashGuardConfig(): BashGuardConfig {
	const malformed = malformedConfigPath();
	if (malformed === undefined) {
		return parseBashGuardConfig(loadJsonConfigWithLegacyFallback<unknown>("mono-bash-guard"));
	}
	warnMalformedOnce(malformed);
	return { ...STRICT_BASH_GUARD_CONFIG };
}
