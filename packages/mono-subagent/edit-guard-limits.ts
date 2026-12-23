/**
 * edit-guard-limits — reads the edit guard limits in a `worker` child.
 *
 * The limits are the ones `mono-edit-guard` uses on the main session, read from
 * the same `~/.config/mono-edit-guard/config.json` (XDG-aware, one-way legacy
 * fallback) and parsed by the shared `parseEditGuardLimits` from
 * `@hs1n/mono-guard-rules`.
 */

import { type EditGuardLimits, parseEditGuardLimits } from "@hs1n/mono-guard-rules";
import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

export function loadEditGuardLimits(): EditGuardLimits {
	return parseEditGuardLimits(loadJsonConfigWithLegacyFallback<unknown>("mono-edit-guard"));
}
