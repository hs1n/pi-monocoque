/**
 * config — the mono-goal config file.
 *
 * `~/.config/mono-goal/config.json` (XDG-aware through `@hs1n/rpiv-config`,
 * with the one-way legacy fallback). The only key today is `maxTurns`, the
 * number of automatic continuations after an unmet goal. It is read fresh on
 * every `/goal <text>` so a hand edit applies without `/reload`.
 */

import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

/** Default continuation limit when the config is missing or invalid. */
export const DEFAULT_MAX_TURNS = 3;

export interface GoalConfig {
	/** Maximum automatic continuations after an unmet goal, at least 1. */
	maxTurns: number;
}

export function loadGoalConfig(): GoalConfig {
	const raw = loadJsonConfigWithLegacyFallback<{ maxTurns?: unknown }>("mono-goal");
	const maxTurns = raw.maxTurns;
	if (typeof maxTurns === "number" && Number.isInteger(maxTurns) && maxTurns >= 1) {
		return { maxTurns };
	}
	return { maxTurns: DEFAULT_MAX_TURNS };
}
