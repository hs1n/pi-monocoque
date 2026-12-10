/**
 * Skill ↔ subagent contract: the `Agent` tool of mono-subagent accepts only the
 * two profiles `scout` and `worker`, and a brief is a file under `_shared/briefs/`.
 * A skill that names an old agent or role as `subagent_type`, or points at a brief
 * that does not exist, would fail at dispatch time — catch it here instead.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SKILLS_DIR = fileURLToPath(new URL("..", import.meta.url));
const BRIEFS_DIR = join(SKILLS_DIR, "_shared", "briefs");
const PROFILES = new Set(["scout", "worker"]);

const briefs = new Set(
	readdirSync(BRIEFS_DIR)
		.filter((f) => f.endsWith(".md"))
		.map((f) => f.slice(0, -3)),
);

const declaredProfile = (brief: string) =>
	readFileSync(join(BRIEFS_DIR, `${brief}.md`), "utf-8").match(/^Dispatch profile: `(\w+)`/m)?.[1];

const skills = readdirSync(SKILLS_DIR, { withFileTypes: true })
	.filter((d) => d.isDirectory() && !d.name.startsWith("_"))
	.map((d) => ({ name: d.name, body: readFileSync(join(SKILLS_DIR, d.name, "SKILL.md"), "utf-8") }));

describe("subagent briefs", () => {
	it("ships 15 briefs, each declaring a dispatch profile", () => {
		expect(briefs.size).toBe(15);
		for (const brief of briefs) {
			const body = readFileSync(join(BRIEFS_DIR, `${brief}.md`), "utf-8");
			expect(body.startsWith(`# Brief: ${brief}\n`), brief).toBe(true);
			expect(body, brief).toMatch(/^Dispatch profile: `(scout|worker)`\./m);
		}
	});
});

describe.each(skills)("skill $name dispatch", ({ body }) => {
	const list = body.match(/^All briefs in this skill run as `(\w+)`: (.+)\.$/m);

	it("uses only the scout and worker profiles as subagent_type", () => {
		const values = [...body.matchAll(/subagent_type:\s*["`]?([<\w-]+>?)/g)].map((m) => m[1]);
		for (const value of values) expect(PROFILES, value).toContain(value);
	});

	it("points only at briefs that exist", () => {
		const cited = [...body.matchAll(/_shared\/briefs\/([\w-]+)\.md/g)].map((m) => m[1]);
		for (const brief of cited) expect(briefs, brief).toContain(brief);
	});

	it("lists only briefs whose declared profile matches the skill's profile", () => {
		if (!list) return;
		const listed = [...list[2].matchAll(/`([\w-]+)`/g)].map((m) => m[1]);
		expect(listed.length).toBeGreaterThan(0);
		for (const brief of listed) {
			expect(briefs, brief).toContain(brief);
			expect(declaredProfile(brief), brief).toBe(list[1]);
		}
	});

	it("dispatches only with the listed profile, and only listed briefs", () => {
		if (!list) return;
		const values = [...body.matchAll(/subagent_type:\s*["`]?(\w+)/g)].map((m) => m[1]);
		for (const value of values) expect(value).toBe(list[1]);
		const named = [...body.matchAll(/brief:? `?([\w-]+)`?/g)].map((m) => m[1]).filter((b) => briefs.has(b));
		for (const brief of named) expect(list[2], brief).toContain(`\`${brief}\``);
	});
});
