/**
 * config — the mono-goal config file.
 *
 * `~/.config/mono-goal/config.json` (XDG-aware through `@hs1n/rpiv-config`,
 * with the one-way legacy fallback). `maxTurns` is the number of automatic
 * continuations after an unmet goal. `judgeModel` (`provider/id`) is the
 * model of the judge side call. `commandTimeoutSec` is the time limit of one
 * command criterion. The file is read fresh on every `/goal <text>` and on
 * every check, so a hand edit applies without `/reload`.
 *
 * `loadGuardOptions` reads the bash guard config (`mono-bash-guard/config.json`)
 * with the shared parser of `@hs1n/mono-guard-rules`. Its `enabled` key is not
 * used: a goal runs its commands with no person at the keyboard, so the guard
 * rules always apply.
 */

import { type GuardOptions, parseBashGuardConfig } from "@hs1n/mono-guard-rules";
import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

/** Default continuation limit when the config is missing or invalid. */
export const DEFAULT_MAX_TURNS = 3;

/** Default time limit of one command criterion, in seconds. */
export const DEFAULT_COMMAND_TIMEOUT_SEC = 120;

/** The longest time limit the host shell runner accepts, in seconds. */
const MAX_COMMAND_TIMEOUT_SEC = 2_147_483;

export interface GoalConfig {
	/** Maximum automatic continuations after an unmet goal, at least 1. */
	maxTurns: number;
	/** The judge model as `provider/id`. Unset when missing or not a non-empty string. */
	judgeModel?: string;
	/** The time limit of one command criterion, in seconds. */
	commandTimeoutSec: number;
}

export function loadGoalConfig(): GoalConfig {
	const raw = loadJsonConfigWithLegacyFallback<{
		maxTurns?: unknown;
		judgeModel?: unknown;
		commandTimeoutSec?: unknown;
	}>("mono-goal");
	const maxTurns =
		typeof raw.maxTurns === "number" && Number.isInteger(raw.maxTurns) && raw.maxTurns >= 1
			? raw.maxTurns
			: DEFAULT_MAX_TURNS;
	const commandTimeoutSec =
		typeof raw.commandTimeoutSec === "number" &&
		Number.isFinite(raw.commandTimeoutSec) &&
		raw.commandTimeoutSec > 0 &&
		raw.commandTimeoutSec <= MAX_COMMAND_TIMEOUT_SEC
			? raw.commandTimeoutSec
			: DEFAULT_COMMAND_TIMEOUT_SEC;
	const judgeModel = typeof raw.judgeModel === "string" ? raw.judgeModel.trim() : "";
	return judgeModel ? { maxTurns, judgeModel, commandTimeoutSec } : { maxTurns, commandTimeoutSec };
}

/** The push rules of the bash guard config. The guard applies also when that config turns it off. */
export function loadGuardOptions(): GuardOptions {
	const config = parseBashGuardConfig(loadJsonConfigWithLegacyFallback<unknown>("mono-bash-guard"));
	return { allowBranchPush: config.allowBranchPush, protectedBranches: config.protectedBranches };
}
