/**
 * edit-guard-limits — reads the edit guard limits in a `worker` child.
 *
 * The limits are the ones `mono-edit-guard` uses on the main session, read from
 * the same `~/.config/mono-edit-guard/config.json` (XDG-aware, one-way legacy
 * fallback). The pure checks live in `@hs1n/mono-guard-rules`.
 */

import { DEFAULT_EDIT_GUARD_LIMITS, type EditGuardLimits } from "@hs1n/mono-guard-rules";
import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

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
		maxEditLines: positiveInteger(config.maxEditLines, DEFAULT_EDIT_GUARD_LIMITS.maxEditLines),
		maxWriteLines: positiveInteger(config.maxWriteLines, DEFAULT_EDIT_GUARD_LIMITS.maxWriteLines),
		maxRepeatedLines: positiveInteger(config.maxRepeatedLines, DEFAULT_EDIT_GUARD_LIMITS.maxRepeatedLines),
	};
}
