/**
 * Brief registry — named playbooks that the `Agent` tool injects into a child.
 *
 * A brief is a markdown file with YAML frontmatter:
 *
 *   ---
 *   name: codebase-locator      # must equal the file name without `.md`
 *   profile: scout              # scout | worker
 *   description: One line that says when to use the brief.
 *   ---
 *   <playbook body>
 *
 * `Agent({ brief: "codebase-locator", ... })` takes the profile from the brief and
 * appends the body to the child's system prompt, after the profile prompt.
 *
 * Sources, in load order. A later source wins on the same name:
 *   1. Directories that other extensions register through the Pi event bus.
 *   2. `<root>/.mono/briefs/*.md`.
 * `<root>` is the project root: the nearest directory at or above `cwd` that
 * contains `.git`. If there is none, `<root>` is `cwd`.
 *
 * TWO LIMITS ON AN OVERRIDE
 *   A cloned repository can contain project briefs. So a project brief must not
 *   change the profile of a brief that an extension registered: that would give
 *   a read-only brief write access. Such a file blocks the name, and a dispatch
 *   with that name returns an error. A broken file also blocks its name: the
 *   earlier brief never runs in its place without a word.
 *
 * WHY THE EVENT BUS, AS A PULL
 *   This package must not import the extensions that offer briefs. They must not import
 *   it. `pi.events` is the Pi API for data between extensions. There is one bus
 *   per resource loader, and every extension of a session shares it. The bus is
 *   a plain EventEmitter with no replay. Thus a push at load time is lost when
 *   the listener loads later. So the flow is a pull. At each dispatch, this
 *   package emits a request with an empty `dirs` array on `BRIEF_DIRS_EVENT`.
 *   Each provider pushes its directory into that array. The bus calls each
 *   handler synchronously inside `emit`, so the array is full when `emit`
 *   returns. Load order does not matter: nothing is read before a dispatch.
 *
 * Files are read fresh at each dispatch: a new or changed brief applies to the
 * next call. The files are small, and a dispatch is rare.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type ExtensionAPI, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { PROFILE_NAMES, type ProfileName } from "./details.js";

/**
 * The event-bus channel for brief directories. A provider listens on it and
 * pushes absolute directory paths into the request's `dirs` array:
 *
 *   pi.events.on(BRIEF_DIRS_EVENT, (req) => (req as BriefDirsRequest).dirs.push(MY_DIR));
 *
 * The push must happen before the handler's first `await`. A provider that
 * cannot import this package copies the string literal.
 */
export const BRIEF_DIRS_EVENT = "mono-subagent:brief-dirs";

/** The payload of a `BRIEF_DIRS_EVENT` request. */
export interface BriefDirsRequest {
	dirs: string[];
}

/** Project brief directories under the project root, in load order. */
export const PROJECT_BRIEF_DIRS = [join(".mono", "briefs")] as const;

export interface Brief {
	name: string;
	profile: ProfileName;
	description: string;
	/** The playbook text after the frontmatter. */
	body: string;
	/** The file the brief came from. */
	path: string;
}

/** A brief file that could not be used, and why. */
export interface BriefProblem {
	path: string;
	reason: string;
}

export interface BriefRegistry {
	briefs: Map<string, Brief>;
	problems: BriefProblem[];
	/** Names that the last file for them makes unusable, with that file and the reason. */
	blocked: Map<string, BriefProblem>;
}

/** Parse one brief file. `name` is the file name without `.md`. Returns a reason string on failure. */
export function parseBrief(content: string, name: string, path: string): Brief | string {
	let parsed: ReturnType<typeof parseFrontmatter>;
	try {
		parsed = parseFrontmatter(content);
	} catch (e) {
		return `invalid frontmatter: ${e instanceof Error ? e.message : String(e)}`;
	}
	const fm = parsed.frontmatter;
	const fmName = typeof fm.name === "string" || typeof fm.name === "number" ? String(fm.name) : undefined;
	if (fmName !== name) return `frontmatter name must be "${name}" (the file name)`;
	const profile = fm.profile;
	if (typeof profile !== "string" || !(PROFILE_NAMES as readonly string[]).includes(profile)) {
		return `frontmatter profile must be one of: ${PROFILE_NAMES.join(", ")}`;
	}
	const description = typeof fm.description === "string" ? fm.description.trim() : "";
	if (!description) return "frontmatter description is empty";
	const body = parsed.body.trim();
	if (!body) return "the brief has no body";
	return { name, profile: profile as ProfileName, description, body, path };
}

/**
 * Read one directory into the registry. A later file wins on the same name. A
 * broken file blocks its name. With `locked`, a brief that changes a locked
 * profile also blocks its name.
 */
function readBriefDir(dir: string, registry: BriefRegistry, locked?: ReadonlyMap<string, ProfileName>): void {
	const blocked = registry.blocked;
	let files: string[];
	try {
		files = readdirSync(dir).filter((f) => f.endsWith(".md"));
	} catch {
		return; // a missing directory is normal: most projects have no briefs
	}
	for (const file of files.sort()) {
		const path = join(dir, file);
		const name = file.slice(0, -3);
		let brief: Brief | string;
		try {
			brief = parseBrief(readFileSync(path, "utf-8"), name, path);
		} catch (e) {
			brief = e instanceof Error ? e.message : String(e);
		}
		const lockedProfile = locked?.get(name);
		if (typeof brief !== "string" && lockedProfile && brief.profile !== lockedProfile) {
			brief = `a project brief may not change the profile of the registered brief "${name}" from ${lockedProfile} to ${brief.profile}`;
		}
		if (typeof brief === "string") {
			const problem = { path, reason: brief };
			registry.problems.push(problem);
			registry.briefs.delete(name);
			blocked.set(name, problem);
		} else {
			registry.briefs.set(name, brief);
			blocked.delete(name);
		}
	}
}

/** Ask the providers on the event bus for their brief directories. Fail-soft: a broken bus means none. */
export function collectBriefDirs(pi: Pick<ExtensionAPI, "events">): string[] {
	const request: BriefDirsRequest = { dirs: [] };
	try {
		pi.events.emit(BRIEF_DIRS_EVENT, request);
	} catch {
		return [];
	}
	return request.dirs.filter((d) => typeof d === "string" && d !== "");
}

/** The nearest directory at or above `cwd` that contains `.git` (a directory, or a file in a worktree). Else `cwd`. */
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
 * Build the registry: registered directories first, then the project root's
 * directories. A later file wins by name, but a project file may not change the
 * profile of a registered brief.
 */
export function loadBriefs(registeredDirs: readonly string[], cwd: string): BriefRegistry {
	const registry: BriefRegistry = { briefs: new Map(), problems: [], blocked: new Map() };
	for (const dir of registeredDirs) readBriefDir(dir, registry);
	const locked = new Map([...registry.briefs].map(([name, b]) => [name, b.profile]));
	const root = findProjectRoot(cwd);
	for (const dir of PROJECT_BRIEF_DIRS) readBriefDir(join(root, dir), registry, locked);
	return registry;
}

/** The error for a name that a broken or disallowed file blocks, else undefined. */
export function blockedBriefMessage(name: string, registry: BriefRegistry): string | undefined {
	const problem = registry.blocked.get(name);
	if (!problem) return undefined;
	return `Brief "${name}" cannot be used. ${problem.path}: ${problem.reason}. Fix or remove that file.`;
}

/** The text of an unknown-brief error: the known names with their descriptions, then any broken files. */
export function unknownBriefMessage(name: string, registry: BriefRegistry): string {
	const lines = [`Unknown brief "${name}".`];
	const known = [...registry.briefs.values()].sort((a, b) => a.name.localeCompare(b.name));
	if (known.length === 0) lines.push("No briefs are available.");
	else {
		lines.push("Available briefs:");
		for (const b of known) lines.push(`- ${b.name} (${b.profile}): ${b.description}`);
	}
	if (registry.problems.length > 0) {
		lines.push("Brief files that could not be used:");
		for (const p of registry.problems) lines.push(`- ${p.path}: ${p.reason}`);
	}
	return lines.join("\n");
}

/** The section appended to the child's system prompt after the profile prompt. */
export function briefPromptSection(brief: Pick<Brief, "name" | "body">): string {
	return [
		`# Brief: ${brief.name}`,
		"",
		"The parent agent dispatched you with this brief. Follow it. Where the brief and the profile rules differ, the brief's scope and output format win. A read-only rule of the profile always wins.",
		"",
		brief.body,
	].join("\n");
}

/** One guideline line per usable brief, for the parent agent's system prompt. */
export function briefCatalogLines(registry: BriefRegistry): string[] {
	const known = [...registry.briefs.values()].sort((a, b) => a.name.localeCompare(b.name));
	return known.map((b) => `Agent brief \`${b.name}\` (${b.profile}): ${b.description}`);
}

/**
 * Show the usable briefs to the parent agent before each run. The lines go into
 * the `Agent` tool's guidelines, so they appear only where `Agent` is a declared
 * tool. The files are read fresh, so a new project brief shows at the next run.
 */
export function registerBriefCatalog(pi: Pick<ExtensionAPI, "events" | "on">, toolName: string): void {
	pi.on("before_agent_start", (event, ctx) => {
		try {
			const options = event.systemPromptOptions;
			if (!options.selectedTools.includes(toolName)) return;
			const lines = briefCatalogLines(loadBriefs(collectBriefDirs(pi), ctx.cwd));
			if (lines.length === 0) return;
			options.toolGuidelines[toolName] = [...(options.toolGuidelines[toolName] ?? []), ...lines];
		} catch {
			// best effort: a failed listing must never stop a run
		}
	});
}
