/**
 * config — the mono-goal config file.
 *
 * `~/.config/mono-goal/config.json` (XDG-aware through `@hs1n/rpiv-config`,
 * with the one-way legacy fallback). `maxTurns` is the number of automatic
 * continuations after an unmet goal. `judgeModel` (`provider/id`) is the
 * model of the judge side call. The file is read fresh on every `/goal <text>`
 * and on every check, so a hand edit applies without `/reload`.
 */

import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

/** Default continuation limit when the config is missing or invalid. */
export const DEFAULT_MAX_TURNS = 3;

export interface GoalConfig {
	/** Maximum automatic continuations after an unmet goal, at least 1. */
	maxTurns: number;
	/** The judge model as `provider/id`. Unset when missing or not a non-empty string. */
	judgeModel?: string;
}

export function loadGoalConfig(): GoalConfig {
	const raw = loadJsonConfigWithLegacyFallback<{ maxTurns?: unknown; judgeModel?: unknown }>("mono-goal");
	const maxTurns =
		typeof raw.maxTurns === "number" && Number.isInteger(raw.maxTurns) && raw.maxTurns >= 1
			? raw.maxTurns
			: DEFAULT_MAX_TURNS;
	const judgeModel = typeof raw.judgeModel === "string" ? raw.judgeModel.trim() : "";
	return judgeModel ? { maxTurns, judgeModel } : { maxTurns };
}
