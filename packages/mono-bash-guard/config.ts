/**
 * config — reads the bash guard settings from ~/.config/mono-bash-guard/config.json
 * (XDG-aware, with the one-way legacy fallback of @hs1n/rpiv-config). The file
 * is read fresh on each call; a value of the wrong type falls back to the
 * default. The pure parsing lives in `@hs1n/mono-guard-rules`, so `mono-goal`
 * parses the same file the same way.
 */

import { type BashGuardConfig, DEFAULT_BASH_GUARD_CONFIG, parseBashGuardConfig } from "@hs1n/mono-guard-rules";
import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

export type { BashGuardConfig };

export const DEFAULT_CONFIG: BashGuardConfig = DEFAULT_BASH_GUARD_CONFIG;

export function loadBashGuardConfig(): BashGuardConfig {
	return parseBashGuardConfig(loadJsonConfigWithLegacyFallback<unknown>("mono-bash-guard"));
}
