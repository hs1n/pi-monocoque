/**
 * Skill ↔ subagent contract: the `Agent` tool of rpiv-subagent accepts only the
 * four PDCA roles, and a brief is a file under `_shared/briefs/`. A skill that
 * names an old agent as `subagent_type`, or points at a brief that does not
 * exist, would fail at dispatch time — catch it here instead.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SKILLS_DIR = fileURLToPath(new URL("..", import.meta.url));
const BRIEFS_DIR = join(SKILLS_DIR, "_shared", "briefs");
const ROLES = new Set(["plan", "do", "check", "act", "<role>"]);

const briefs = new Set(
	readdirSync(BRIEFS_DIR)
		.filter((f) => f.endsWith(".md"))
		.map((f) => f.slice(0, -3)),
);

const skills = readdirSync(SKILLS_DIR, { withFileTypes: true })
	.filter((d) => d.isDirectory() && !d.name.startsWith("_"))
	.map((d) => ({ name: d.name, body: readFileSync(join(SKILLS_DIR, d.name, "SKILL.md"), "utf-8") }));

describe("subagent briefs", () => {
	it("ships 15 briefs, each declaring a dispatch role", () => {
		expect(briefs.size).toBe(15);
		for (const brief of briefs) {
			const body = readFileSync(join(BRIEFS_DIR, `${brief}.md`), "utf-8");
			expect(body.startsWith(`# Brief: ${brief}\n`), brief).toBe(true);
			expect(body, brief).toMatch(/^Dispatch role: `(plan|check|do|act)`\./m);
		}
	});
});

describe.each(skills)("skill $name dispatch", ({ body }) => {
	it("uses only PDCA roles as subagent_type", () => {
		const values = [...body.matchAll(/subagent_type:\s*["`]?([<\w-]+>?)/g)].map((m) => m[1]);
		for (const value of values) expect(ROLES, value).toContain(value);
	});

	it("points only at briefs that exist", () => {
		const cited = [...body.matchAll(/_shared\/briefs\/([\w-]+)\.md/g)].map((m) => m[1]);
		for (const brief of cited) expect(briefs, brief).toContain(brief);
	});

	it("maps every brief in its dispatch table to the brief's own role", () => {
		for (const m of body.matchAll(/^\| `([\w-]+)` \| `(plan|do|check|act)` \|$/gm)) {
			const declared = readFileSync(join(BRIEFS_DIR, `${m[1]}.md`), "utf-8").match(/^Dispatch role: `(\w+)`/m)?.[1];
			expect(declared, m[1]).toBe(m[2]);
		}
	});
});
