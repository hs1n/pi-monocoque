/**
 * models-config-sources — shared key-universe gatherers for the models.json
 * surfaces. Used by the /mono-models picker (to populate pickers) and the
 * session_start warn-on-miss validator (to detect typo'd keys).
 *
 *   - SUBAGENT_PROFILE_NAMES: agent keys    ← the two profiles of @hs1n/mono-subagent
 *   - agentKeyNames(cwd): agent keys        ← the profiles, then the brief names
 *   - skillCommandNames(pi): skill keys     ← pi.getCommands() source==="skill"
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { listBriefNames } from "./brief-dirs.js";

/**
 * The `agents.<key>` universe: the profiles `@hs1n/mono-subagent` dispatches.
 * Kept as a literal rather than imported — orchestrator never value-imports a
 * sibling. Keep in sync with that package's `PROFILE_NAMES`.
 */
export const SUBAGENT_PROFILE_NAMES: readonly string[] = ["scout", "worker"];

/**
 * All valid `agents.<key>` names: the profiles, then the brief names that
 * rpiv-pi can see from `cwd` (see `listBriefNames`). A non-profile key is a
 * brief override: mono-subagent puts it over the profile entry for that brief.
 */
export function agentKeyNames(cwd: string): string[] {
	const profiles = new Set(SUBAGENT_PROFILE_NAMES);
	return [...SUBAGENT_PROFILE_NAMES, ...listBriefNames(cwd).filter((n) => !profiles.has(n))];
}

/** Registered skill names (post `skill:` prefix strip), sorted — live registry. */
export function skillCommandNames(pi: ExtensionAPI): string[] {
	return pi
		.getCommands()
		.filter((c: { source?: string }) => c.source === "skill")
		.map((c: { name: string }) => (c.name.startsWith("skill:") ? c.name.slice("skill:".length) : c.name))
		.sort();
}
