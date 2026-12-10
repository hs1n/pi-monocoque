/**
 * Offer rpiv-pi's bundled briefs (`skills/_shared/briefs/`) to the `Agent` tool
 * of the mono-subagent sibling.
 *
 * mono-subagent asks for brief directories at each dispatch: it emits a request
 * with an empty `dirs` array on the Pi event bus, and each provider pushes its
 * directory into it. This file must not import mono-subagent (see
 * sibling-import-graph.test.ts), so the channel name is a copy of
 * `BRIEF_DIRS_EVENT` in mono-subagent's briefs.ts. brief-dirs.test.ts checks
 * that the two strings match.
 *
 * The push is synchronous: the bus collects the array as soon as `emit` returns.
 */

import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BUNDLED_SKILLS_DIR } from "./paths.js";

export const BRIEF_DIRS_EVENT = "mono-subagent:brief-dirs";

export const BUNDLED_BRIEFS_DIR = join(BUNDLED_SKILLS_DIR, "_shared", "briefs");

export function registerBriefDirs(pi: ExtensionAPI): void {
	pi.events.on(BRIEF_DIRS_EVENT, (request) => {
		const dirs = (request as { dirs?: unknown } | null)?.dirs;
		if (Array.isArray(dirs)) dirs.push(BUNDLED_BRIEFS_DIR);
	});
}
