/**
 * Skill ↔ brief contract. A skill dispatches `Agent({ brief: "<name>", ... })`,
 * and the `Agent` tool of mono-subagent finds the brief under `_shared/briefs/`
 * (the orchestrator's brief-dirs.ts offers that directory). A brief file with bad
 * frontmatter, or a skill that names a brief that does not exist, would fail at
 * dispatch time — catch it here instead. A skill must not fall back to the old
 * form that told the child to read the brief file itself. A skill may cite a
 * brief file for the orchestrator, but only as `${SKILL_DIR}/../_shared/briefs/<name>.md`,
 * and that file must exist.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

const SKILLS_DIR = fileURLToPath(new URL("..", import.meta.url));
const BRIEFS_DIR = join(SKILLS_DIR, "_shared", "briefs");
const PROFILES = new Set(["scout", "worker"]);

const briefFiles = readdirSync(BRIEFS_DIR)
	.filter((f) => f.endsWith(".md"))
	.map((f) => ({ name: f.slice(0, -3), content: readFileSync(join(BRIEFS_DIR, f), "utf-8") }));
const briefs = new Set(briefFiles.map((b) => b.name));

const skills = readdirSync(SKILLS_DIR, { withFileTypes: true })
	.filter((d) => d.isDirectory() && !d.name.startsWith("_"))
	.map((d) => ({ name: d.name, body: readFileSync(join(SKILLS_DIR, d.name, "SKILL.md"), "utf-8") }));

/** `brief: "x"` in a call, or `` brief: `x` `` in a bullet. Placeholders such as `<brief>` are skipped. */
const namedBriefs = (body: string) => [...body.matchAll(/\bbrief:\s*["`]([\w-]+)["`]/g)].map((m) => m[1]);

describe("subagent briefs", () => {
	it("ships 12 briefs", () => {
		expect(briefs.size).toBe(12);
	});

	it.each(briefFiles)("$name has valid frontmatter and a body", ({ name, content }) => {
		expect(content.startsWith("---\n"), name).toBe(true);
		const { frontmatter, body } = parseFrontmatter(content);
		expect(frontmatter.name).toBe(name);
		expect(PROFILES).toContain(frontmatter.profile);
		expect(typeof frontmatter.description).toBe("string");
		expect(String(frontmatter.description).trim()).not.toBe("");
		expect(body.trim()).not.toBe("");
	});

	it.each(briefFiles)("$name no longer tells the child to read the file first", ({ content }) => {
		expect(content).not.toMatch(/^Dispatch profile:/m);
		expect(content).not.toMatch(/tells the child to read this file/);
	});
});

describe.each(skills)("skill $name dispatch", ({ body }) => {
	it("names only briefs that exist", () => {
		for (const brief of namedBriefs(body)) expect(briefs, brief).toContain(brief);
	});

	it("cites brief files only by a resolvable path, and has no read-the-brief-first prompts", () => {
		const cited = [...body.matchAll(/(\S*)_shared\/briefs\/([\w-]*)(\.md)?/g)];
		for (const [match, prefix, name, ext] of cited) {
			expect(prefix.endsWith(`\`\${SKILL_DIR}/../`), match).toBe(true);
			expect(ext, match).toBe(".md");
			expect(briefs, match).toContain(name);
		}
		expect(body).not.toMatch(/Read .* first and follow it as your brief/);
		expect(body).not.toMatch(/Read [^.\n]*_shared\/briefs\//);
	});

	it("uses only the scout and worker profiles where it gives subagent_type without a brief", () => {
		const values = [...body.matchAll(/subagent_type:\s*["`]?([<\w-]+>?)/g)].map((m) => m[1]);
		for (const value of values) expect(PROFILES, value).toContain(value);
	});

	it("lists every brief it names in its Subagent dispatch section", () => {
		const list = body.match(/^Briefs in this skill: (.+)\. "The `<brief>` agent"/m);
		const named = namedBriefs(body);
		if (!list) {
			expect(named).toEqual([]);
			return;
		}
		const listed = [...list[1].matchAll(/`([\w-]+)`/g)].map((m) => m[1]);
		expect(listed.length).toBeGreaterThan(0);
		for (const brief of listed) expect(briefs, brief).toContain(brief);
		for (const brief of named) expect(listed, brief).toContain(brief);
	});
});
