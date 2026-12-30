/**
 * bash-guard-config — the pure parser of the bash guard config
 * (`mono-bash-guard/config.json`). The keys and their fallbacks have one home,
 * so `mono-bash-guard` and `mono-goal` read the same file the same way. The
 * caller owns loading the JSON file; this stays pure.
 */

import { DEFAULT_PROTECTED_BRANCHES } from "./rules.js";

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

export const DEFAULT_BASH_GUARD_CONFIG: BashGuardConfig = {
	enabled: true,
	allowBranchPush: true,
	protectedBranches: DEFAULT_PROTECTED_BRANCHES,
	autoContinue: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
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

/**
 * Parse a raw bash guard config object. A missing or non-object config, and
 * each key of the wrong type, fall back to `DEFAULT_BASH_GUARD_CONFIG`.
 */
export function parseBashGuardConfig(raw: unknown): BashGuardConfig {
	const config = isRecord(raw) ? raw : {};
	return {
		enabled: bool(config.enabled, DEFAULT_BASH_GUARD_CONFIG.enabled),
		allowBranchPush: bool(config.allowBranchPush, DEFAULT_BASH_GUARD_CONFIG.allowBranchPush),
		protectedBranches: branchList(config.protectedBranches, DEFAULT_BASH_GUARD_CONFIG.protectedBranches),
		autoContinue: bool(config.autoContinue, DEFAULT_BASH_GUARD_CONFIG.autoContinue),
	};
}
