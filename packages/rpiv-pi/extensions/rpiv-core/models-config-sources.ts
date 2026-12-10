/**
 * models-config-sources — shared key-universe gatherers for the models.json
 * surfaces. Used by the /rpiv-models picker (to populate pickers) and the
 * session_start warn-on-miss validator (to detect typo'd keys).
 *
 *   - SUBAGENT_PROFILE_NAMES: agent keys    ← the two profiles of @hs1n/mono-subagent
 *   - skillCommandNames(pi): skill keys     ← pi.getCommands() source==="skill"
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * The `agents.<key>` universe: the profiles `@hs1n/mono-subagent` dispatches.
 * Kept as a literal rather than imported — rpiv-core never value-imports a
 * sibling. Keep in sync with that package's `PROFILE_NAMES`.
 */
export const SUBAGENT_PROFILE_NAMES: readonly string[] = ["scout", "worker"];

/** Registered skill names (post `skill:` prefix strip), sorted — live registry. */
export function skillCommandNames(pi: ExtensionAPI): string[] {
	return pi
		.getCommands()
		.filter((c: { source?: string }) => c.source === "skill")
		.map((c: { name: string }) => (c.name.startsWith("skill:") ? c.name.slice("skill:".length) : c.name))
		.sort();
}
