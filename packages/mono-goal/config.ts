/**
 * config — the mono-goal config file.
 *
 * `~/.config/mono-goal/config.json` (XDG-aware through `@hs1n/rpiv-config`,
 * with the one-way legacy fallback). `maxTurns` is the number of automatic
 * continuations after an unmet goal. `judgeModel` (`provider/id`) is the
 * model of the judge side call. `commandTimeoutSec` is the time limit of one
 * command criterion. The autonomy limits are `maxAttemptsPerCriterion`,
 * `maxStaleRuns`, `stopOnRegression` and `maxCostUsd` (default 1, in US
 * dollars). The file is read fresh on every `/goal <text>`, so a hand edit
 * applies without `/reload`. A goal keeps the `judgeModel` and `stopOnRegression`
 * of that time; a goal with no judge model reads it again when it is loaded or
 * resumed. `commandTimeoutSec` is read at every check.
 *
 * `loadGuardOptions` reads the bash guard config (`mono-bash-guard/config.json`)
 * with the shared parser of `@hs1n/mono-guard-rules`. Its `enabled` key is not
 * used: a goal runs its commands with no person at the keyboard, so the guard
 * rules always apply. A bash guard config file that exists but does not parse
 * gives the strict value: no push is allowed until the user fixes it.
 */

import { existsSync, statSync } from "node:fs";
import {
	type BashGuardConfig,
	type GuardOptions,
	malformedBashGuardConfigWarning,
	parseBashGuardConfig,
	STRICT_BASH_GUARD_CONFIG,
} from "@hs1n/mono-guard-rules";
import { configReadCandidates, isMalformedConfig, loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

/** Default continuation limit when the config is missing or invalid. */
export const DEFAULT_MAX_TURNS = 3;

/** Default time limit of one command criterion, in seconds. */
export const DEFAULT_COMMAND_TIMEOUT_SEC = 120;

/** Default continuations that may name one criterion before the loop stops. */
export const DEFAULT_MAX_ATTEMPTS = 2;

/** Default checks in a row without fewer failed criteria before the loop stops. */
export const DEFAULT_MAX_STALE_RUNS = 2;

/** Default cost limit of a goal, in US dollars: work with no user prompt stops after about $1. */
export const DEFAULT_MAX_COST_USD = 1;

/** The longest time limit the host shell runner accepts, in seconds. */
const MAX_COMMAND_TIMEOUT_SEC = 2_147_483;

export interface GoalConfig {
	/** Maximum automatic continuations after an unmet goal, at least 1. */
	maxTurns: number;
	/** The judge model as `provider/id`. Unset when missing or not a non-empty string. */
	judgeModel?: string;
	/** The time limit of one command criterion, in seconds. */
	commandTimeoutSec: number;
	/** Stop when a criterion still fails after this many continuations that named it. */
	maxAttemptsPerCriterion: number;
	/** Stop when the failed criteria did not get fewer for this many checks. */
	maxStaleRuns: number;
	/** Stop at the first regression. */
	stopOnRegression: boolean;
	/** Stop when the goal's cost reaches this many US dollars. */
	maxCostUsd: number;
	/** The `maxCostUsd` value of the file as JSON, when it is set but not a number above 0: the default applies. */
	invalidMaxCostUsd?: string;
}

function positiveInteger(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fallback;
}

export function loadGoalConfig(): GoalConfig {
	const raw = loadJsonConfigWithLegacyFallback<{
		maxTurns?: unknown;
		judgeModel?: unknown;
		commandTimeoutSec?: unknown;
		maxAttemptsPerCriterion?: unknown;
		maxStaleRuns?: unknown;
		stopOnRegression?: unknown;
		maxCostUsd?: unknown;
	}>("mono-goal");
	const maxTurns = positiveInteger(raw.maxTurns, DEFAULT_MAX_TURNS);
	const commandTimeoutSec =
		typeof raw.commandTimeoutSec === "number" &&
		Number.isFinite(raw.commandTimeoutSec) &&
		raw.commandTimeoutSec > 0 &&
		raw.commandTimeoutSec <= MAX_COMMAND_TIMEOUT_SEC
			? raw.commandTimeoutSec
			: DEFAULT_COMMAND_TIMEOUT_SEC;
	const judgeModel = typeof raw.judgeModel === "string" ? raw.judgeModel.trim() : "";
	const config: GoalConfig = {
		maxTurns,
		commandTimeoutSec,
		maxAttemptsPerCriterion: positiveInteger(raw.maxAttemptsPerCriterion, DEFAULT_MAX_ATTEMPTS),
		maxStaleRuns: positiveInteger(raw.maxStaleRuns, DEFAULT_MAX_STALE_RUNS),
		stopOnRegression: raw.stopOnRegression !== false,
		maxCostUsd: DEFAULT_MAX_COST_USD,
	};
	if (judgeModel) config.judgeModel = judgeModel;
	if (typeof raw.maxCostUsd === "number" && Number.isFinite(raw.maxCostUsd) && raw.maxCostUsd > 0) {
		config.maxCostUsd = raw.maxCostUsd;
	} else if (raw.maxCostUsd !== undefined && raw.maxCostUsd !== null) {
		config.invalidMaxCostUsd = String(JSON.stringify(raw.maxCostUsd)).slice(0, 80);
	}
	return config;
}

/** `path@mtime` of each malformed bash guard config already warned about: each check reads it. */
const warnedMalformedGuardConfig = new Set<string>();

/** The bash guard config: a file that exists but does not parse gives the strict value, with one warning. */
function loadBashGuardConfig(): BashGuardConfig {
	const found = configReadCandidates("mono-bash-guard").find((path) => existsSync(path));
	if (found === undefined || !isMalformedConfig(found)) {
		return parseBashGuardConfig(loadJsonConfigWithLegacyFallback<unknown>("mono-bash-guard"));
	}
	let version = found;
	try {
		version = `${found}@${statSync(found).mtimeMs}`;
	} catch {
		// unreadable stat: key by path alone
	}
	if (!warnedMalformedGuardConfig.has(version)) {
		warnedMalformedGuardConfig.add(version);
		console.warn(malformedBashGuardConfigWarning(found));
	}
	return { ...STRICT_BASH_GUARD_CONFIG };
}

/** The push rules of the bash guard config. The guard applies also when that config turns it off. */
export function loadGuardOptions(): GuardOptions {
	const config = loadBashGuardConfig();
	return { allowBranchPush: config.allowBranchPush, protectedBranches: config.protectedBranches };
}
