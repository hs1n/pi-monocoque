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

import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

/**
 * Project brief directories under the project root. A copy of `PROJECT_BRIEF_DIRS` in
 * mono-subagent's briefs.ts. brief-dirs.test.ts checks that the two match.
 */
export const PROJECT_BRIEF_DIRS = [join(".mono", "briefs")] as const;

/**
 * The nearest directory at or above `cwd` that contains `.git`, else `cwd`. A
 * copy of `findProjectRoot` in mono-subagent's briefs.ts; brief-dirs.test.ts
 * checks that the two agree.
 */
export function findProjectRoot(cwd: string): string {
	let dir = resolve(cwd);
	for (;;) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return cwd;
		dir = parent;
	}
}

/**
 * Names of the briefs that rpiv-pi can see: the bundled briefs and the
 * project's briefs under the project root (see `findProjectRoot`). A brief name is its file name without `.md`,
 * because mono-subagent requires the frontmatter `name` to match it. Briefs
 * from other extensions are not in the list. A missing directory gives no names.
 */
export function listBriefNames(cwd: string): string[] {
	const names = new Set<string>();
	const root = findProjectRoot(cwd);
	for (const dir of [BUNDLED_BRIEFS_DIR, ...PROJECT_BRIEF_DIRS.map((d) => join(root, d))]) {
		let files: string[];
		try {
			files = readdirSync(dir);
		} catch {
			continue;
		}
		for (const file of files) if (file.endsWith(".md") && file.length > 3) names.add(file.slice(0, -3));
	}
	return [...names].sort();
}
