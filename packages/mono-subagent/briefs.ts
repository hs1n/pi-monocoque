/**
 * Brief registry — named playbooks that the `Agent` tool injects into a child.
 *
 * A brief is a markdown file with YAML frontmatter:
 *
 *   ---
 *   name: scope-tracer          # must equal the file name without `.md`
 *   profile: scout              # scout | worker
 *   description: One line that says when to use the brief.
 *   ---
 *   <playbook body>
 *
 * `Agent({ brief: "scope-tracer", ... })` takes the profile from the brief and
 * appends the body to the child's system prompt, after the profile prompt.
 *
 * Sources, in load order. A later source wins on the same name:
 *   1. Directories that other extensions register through the Pi event bus.
 *   2. `<cwd>/.rpiv/briefs/*.md` — the directory name from before the rename to `.mono`.
 *   3. `<cwd>/.mono/briefs/*.md`.
 *
 * WHY THE EVENT BUS, AS A PULL
 *   This package must not import its consumers (rpiv-pi). They must not import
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

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

/** Project brief directories under `cwd`, in load order: the legacy `.rpiv` first, so `.mono` wins. */
export const PROJECT_BRIEF_DIRS = [join(".rpiv", "briefs"), join(".mono", "briefs")] as const;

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
	if (fm.name !== name) return `frontmatter name must be "${name}" (the file name)`;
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

function readBriefDir(dir: string, registry: BriefRegistry): void {
	let files: string[];
	try {
		files = readdirSync(dir).filter((f) => f.endsWith(".md"));
	} catch {
		return; // a missing directory is normal: most projects have no briefs
	}
	for (const file of files.sort()) {
		const path = join(dir, file);
		let content: string;
		try {
			content = readFileSync(path, "utf-8");
		} catch (e) {
			registry.problems.push({ path, reason: e instanceof Error ? e.message : String(e) });
			continue;
		}
		const brief = parseBrief(content, file.slice(0, -3), path);
		if (typeof brief === "string") registry.problems.push({ path, reason: brief });
		else registry.briefs.set(brief.name, brief);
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

/** Build the registry: registered directories first, then the project's directories. A later file wins by name. */
export function loadBriefs(registeredDirs: readonly string[], cwd: string): BriefRegistry {
	const registry: BriefRegistry = { briefs: new Map(), problems: [] };
	for (const dir of registeredDirs) readBriefDir(dir, registry);
	for (const dir of PROJECT_BRIEF_DIRS) readBriefDir(join(cwd, dir), registry);
	return registry;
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
		"The orchestrator dispatched you with this brief. Follow it. Where the brief and the profile rules differ, the brief's scope and output format win. A read-only rule of the profile always wins.",
		"",
		brief.body,
	].join("\n");
}
