/**
 * config — reads the bash guard settings from ~/.config/mono-bash-guard/config.json
 * (XDG-aware, with the one-way legacy fallback of @hs1n/rpiv-config). The file
 * is read fresh on each call; a value of the wrong type falls back to the
 * default.
 */

import { DEFAULT_PROTECTED_BRANCHES } from "@hs1n/mono-guard-rules";
import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

export interface BashGuardConfig {
	/** False turns the guard off: no block and no system-prompt guideline. */
	enabled: boolean;
	/** True lets the model run `git push <remote> <branch>` to a branch other than `main` / `master`. */
	allowBranchPush: boolean;
	/**
	 * Branch patterns a push may not reach (`*` matches anything, case ignored). The remote's
	 * default branch is protected on top of this list.
	 */
	protectedBranches: readonly string[];
	/** True resumes the agent after the user runs a blocked command with `!`. */
	autoContinue: boolean;
}

export const DEFAULT_CONFIG: BashGuardConfig = {
	enabled: true,
	allowBranchPush: true,
	protectedBranches: DEFAULT_PROTECTED_BRANCHES,
	autoContinue: true,
};

interface RawConfig {
	enabled?: unknown;
	allowBranchPush?: unknown;
	protectedBranches?: unknown;
	autoContinue?: unknown;
}

function bool(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

/** A list of non-empty strings, else the fallback: one bad entry drops the whole list. */
function branchList(value: unknown, fallback: readonly string[]): readonly string[] {
	if (!Array.isArray(value)) return fallback;
	const list = value.map((v) => (typeof v === "string" ? v.trim() : ""));
	return list.every((v) => v !== "") ? list : fallback;
}

export function loadBashGuardConfig(): BashGuardConfig {
	const config = loadJsonConfigWithLegacyFallback<RawConfig>("mono-bash-guard");
	return {
		enabled: bool(config.enabled, DEFAULT_CONFIG.enabled),
		allowBranchPush: bool(config.allowBranchPush, DEFAULT_CONFIG.allowBranchPush),
		protectedBranches: branchList(config.protectedBranches, DEFAULT_CONFIG.protectedBranches),
		autoContinue: bool(config.autoContinue, DEFAULT_CONFIG.autoContinue),
	};
}
