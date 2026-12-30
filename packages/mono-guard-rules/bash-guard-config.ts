/**
 * bash-guard-config — the pure parser of the bash guard config
 * (`mono-bash-guard/config.json`). The keys and their fallbacks have one home,
 * so `mono-bash-guard` and `mono-goal` read the same file the same way. The
 * caller owns loading the JSON file and printing the warning; this stays pure.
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

/**
 * The value for a config file that exists but does not parse. Its settings cannot be read,
 * so no push is allowed. The guard stays on with the default protected branches.
 */
export const STRICT_BASH_GUARD_CONFIG: BashGuardConfig = {
	...DEFAULT_BASH_GUARD_CONFIG,
	allowBranchPush: false,
};

/** The stderr warning for a bash guard config file at `path` that does not parse. */
export function malformedBashGuardConfigWarning(path: string): string {
	return `mono-bash-guard: invalid config at ${path}, using the strict defaults — git push is blocked until you fix it`;
}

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
 * Parse a raw bash guard config object. A missing config (`undefined`) and each
 * key of the wrong type fall back to `DEFAULT_BASH_GUARD_CONFIG`. A config that
 * is not an object gives `STRICT_BASH_GUARD_CONFIG`. For a file that does not
 * parse, the caller does not call this parser: it uses the strict value directly.
 */
export function parseBashGuardConfig(raw: unknown): BashGuardConfig {
	if (raw !== undefined && !isRecord(raw)) return { ...STRICT_BASH_GUARD_CONFIG };
	const config = isRecord(raw) ? raw : {};
	return {
		enabled: bool(config.enabled, DEFAULT_BASH_GUARD_CONFIG.enabled),
		allowBranchPush: bool(config.allowBranchPush, DEFAULT_BASH_GUARD_CONFIG.allowBranchPush),
		protectedBranches: branchList(config.protectedBranches, DEFAULT_BASH_GUARD_CONFIG.protectedBranches),
		autoContinue: bool(config.autoContinue, DEFAULT_BASH_GUARD_CONFIG.autoContinue),
	};
}
