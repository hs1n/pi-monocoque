/**
 * config — reads the bash guard switch from ~/.config/mono-bash-guard/config.json
 * (XDG-aware, with the one-way legacy fallback of @hs1n/rpiv-config). The file
 * is read fresh on each call; a value that is not a boolean falls back to the
 * default.
 */

import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

export interface BashGuardConfig {
	/** False turns the guard off: no block and no system-prompt guideline. */
	enabled: boolean;
}

export const DEFAULT_CONFIG: BashGuardConfig = { enabled: true };

interface RawConfig {
	enabled?: unknown;
}

export function loadBashGuardConfig(): BashGuardConfig {
	const config = loadJsonConfigWithLegacyFallback<RawConfig>("mono-bash-guard");
	return {
		enabled: typeof config.enabled === "boolean" ? config.enabled : DEFAULT_CONFIG.enabled,
	};
}
