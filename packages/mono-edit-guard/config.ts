/**
 * config — reads the edit guard limits from ~/.config/mono-edit-guard/config.json
 * (XDG-aware, with the one-way legacy fallback of @hs1n/rpiv-config). The file
 * is read fresh on each call; the pure parsing lives in `@hs1n/mono-guard-rules`
 * so the worker child guard parses the same file the same way.
 */

import { type EditGuardLimits, parseEditGuardLimits } from "@hs1n/mono-guard-rules";
import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

export function loadEditGuardLimits(): EditGuardLimits {
	return parseEditGuardLimits(loadJsonConfigWithLegacyFallback<unknown>("mono-edit-guard"));
}
