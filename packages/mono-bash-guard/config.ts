/**
 * config — reads the bash guard settings from ~/.config/mono-bash-guard/config.json
 * (XDG-aware, with the one-way legacy fallback of @hs1n/rpiv-config). The file
 * is read fresh on each call; a value that is not a boolean falls back to the
 * default.
 */

import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

export interface BashGuardConfig {
	/** False turns the guard off: no block and no system-prompt guideline. */
	enabled: boolean;
	/** True lets the model run `git push <remote> <branch>` to a branch other than `main` / `master`. */
	allowBranchPush: boolean;
	/** True resumes the agent after the user runs a blocked command with `!`. */
	autoContinue: boolean;
}

export const DEFAULT_CONFIG: BashGuardConfig = { enabled: true, allowBranchPush: true, autoContinue: true };

interface RawConfig {
	enabled?: unknown;
	allowBranchPush?: unknown;
	autoContinue?: unknown;
}

function bool(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

export function loadBashGuardConfig(): BashGuardConfig {
	const config = loadJsonConfigWithLegacyFallback<RawConfig>("mono-bash-guard");
	return {
		enabled: bool(config.enabled, DEFAULT_CONFIG.enabled),
		allowBranchPush: bool(config.allowBranchPush, DEFAULT_CONFIG.allowBranchPush),
		autoContinue: bool(config.autoContinue, DEFAULT_CONFIG.autoContinue),
	};
}
