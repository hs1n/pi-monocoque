/**
 * config — the mono-turn-kit config file.
 *
 * `~/.config/mono-turn-kit/config.json` (XDG-aware through `@hs1n/rpiv-config`).
 * `maxAutoTurns` is the number of automatic turns in a row with no user prompt.
 * The file is read at each budget check, so a hand edit applies without `/reload`.
 *
 * A file that exists but does not parse gives the strict value, with one warning
 * for each version of the file. In a file that parses, a bad `maxAutoTurns` gives
 * the default. The strict value and the default are the same here: 50.
 */

import { existsSync, statSync } from "node:fs";
import { configReadCandidates, isMalformedConfig, loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";

/** The config directory name. */
export const CONFIG_NAME = "mono-turn-kit";

/** Default and strict budget: automatic turns in a row with no user prompt. */
export const DEFAULT_MAX_AUTO_TURNS = 50;

export interface TurnKitConfig {
	/** Automatic turns in a row with no user prompt, at least 1. */
	maxAutoTurns: number;
}

/**
 * Read the config. `warned` holds `path@mtime` of each malformed file already
 * warned about; the caller keeps it in the shared global slot, so two copies of
 * this module warn once together.
 */
export function loadTurnKitConfig(warned: Set<string>): TurnKitConfig {
	const found = configReadCandidates(CONFIG_NAME).find((path) => existsSync(path));
	if (found !== undefined && isMalformedConfig(found)) {
		let version = found;
		try {
			version = `${found}@${statSync(found).mtimeMs}`;
		} catch {
			// unreadable stat: key by path alone
		}
		if (!warned.has(version)) {
			warned.add(version);
			console.warn(
				`mono-turn-kit: ${found} is not a JSON object; using maxAutoTurns ${DEFAULT_MAX_AUTO_TURNS} until you fix it`,
			);
		}
		return { maxAutoTurns: DEFAULT_MAX_AUTO_TURNS };
	}
	const raw = loadJsonConfigWithLegacyFallback<{ maxAutoTurns?: unknown }>(CONFIG_NAME);
	const value = raw.maxAutoTurns;
	const maxAutoTurns =
		typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : DEFAULT_MAX_AUTO_TURNS;
	return { maxAutoTurns };
}
