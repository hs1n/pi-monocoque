/**
 * config — the mono-autoname config file.
 *
 * `~/.config/mono-autoname/config.json` (XDG-aware through `@hs1n/rpiv-config`,
 * with the one-way legacy fallback). The only key is `enabled`; it is read on
 * every prompt so a hand edit applies without `/reload`.
 */

import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

export const DEFAULT_AUTONAME_ENABLED = true;

export interface AutonameConfig {
	/** Whether an unnamed session is named automatically from its next prompt. */
	enabled: boolean;
}

export function loadAutonameConfig(): AutonameConfig {
	const raw = loadJsonConfigWithLegacyFallback<{ enabled?: unknown }>("mono-autoname");
	if (typeof raw.enabled === "boolean") return { enabled: raw.enabled };
	return { enabled: DEFAULT_AUTONAME_ENABLED };
}
