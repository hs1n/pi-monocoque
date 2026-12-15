/**
 * config — reads the edit guard limits from ~/.config/mono-edit-guard/config.json
 * (XDG-aware, with the one-way legacy fallback of @hs1n/rpiv-config). The file
 * is read fresh on each call; bad keys fall back to the default one by one.
 */

import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";
import { DEFAULT_LIMITS, type EditGuardLimits } from "./guard.js";

interface EditGuardConfig {
	maxEditLines?: unknown;
	maxWriteLines?: unknown;
	maxRepeatedLines?: unknown;
}

function positiveInteger(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fallback;
}

export function loadEditGuardLimits(): EditGuardLimits {
	const config = loadJsonConfigWithLegacyFallback<EditGuardConfig>("mono-edit-guard");
	return {
		maxEditLines: positiveInteger(config.maxEditLines, DEFAULT_LIMITS.maxEditLines),
		maxWriteLines: positiveInteger(config.maxWriteLines, DEFAULT_LIMITS.maxWriteLines),
		maxRepeatedLines: positiveInteger(config.maxRepeatedLines, DEFAULT_LIMITS.maxRepeatedLines),
	};
}
