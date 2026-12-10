/**
 * models-config-sources — shared key-universe gatherers for the models.json
 * surfaces. Used by the /rpiv-models picker (to populate pickers) and the
 * session_start warn-on-miss validator (to detect typo'd keys).
 *
 *   - SUBAGENT_ROLE_NAMES: agent keys       ← the four PDCA roles of @hs1n/mono-subagent
 *   - skillCommandNames(pi): skill keys     ← pi.getCommands() source==="skill"
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * The `agents.<key>` universe: the roles `@hs1n/mono-subagent` dispatches, in
 * PDCA order. Kept as a literal rather than imported — rpiv-core never
 * value-imports a sibling. Keep in sync with that package's `ROLE_NAMES`.
 */
export const SUBAGENT_ROLE_NAMES: readonly string[] = ["plan", "do", "check", "act"];

/** Registered skill names (post `skill:` prefix strip), sorted — live registry. */
export function skillCommandNames(pi: ExtensionAPI): string[] {
	return pi
		.getCommands()
		.filter((c: { source?: string }) => c.source === "skill")
		.map((c: { name: string }) => (c.name.startsWith("skill:") ? c.name.slice("skill:".length) : c.name))
		.sort();
}
