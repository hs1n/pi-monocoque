/**
 * Tests for `BUNDLED_SKILL_NAMES` enumeration. The eager IIFE swallowed
 * `readdirSync` failures into an empty
 * Set with no diagnostic, leaving `validateDag` to reject every skill
 * node as "unknown bundled skill" and the user with no hint that the
 * directory listing itself failed (stripped install, EACCES on the
 * skills dir, race against an unzip).
 *
 * Tests exercise the extracted `loadBundledSkillNames(dir)` helper so
 * the failure path can be driven deterministically; the module-load
 * IIFE just calls the helper against `BUNDLED_SKILLS_DIR`.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUNDLED_SKILL_NAMES, BUNDLED_SKILLS_DIR, loadBundledSkillNames, PACKAGE_ROOT } from "./paths.js";

describe("PACKAGE_ROOT depth assumption", () => {
	// paths.ts and siblings.ts both resolve a directory by walking a FIXED number
	// of levels up from their own location (three dirnames here, four in
	// siblings.ts), and both fail soft: a wrong answer makes the skills directory
	// enumerate to nothing and the sibling specs fall back to npm. Other tests do
	// catch a wrong depth, but they fail on their own subject — a shadow warning,
	// a brief list — so the cause is not obvious. These two assertions name it.

	it("three dirname levels reach the rpiv-pi package root", () => {
		const manifest = join(PACKAGE_ROOT, "package.json");
		expect(existsSync(manifest), `no package.json at PACKAGE_ROOT=${PACKAGE_ROOT}`).toBe(true);
		expect(JSON.parse(readFileSync(manifest, "utf8")).name).toBe("@hs1n/rpiv-pi");
	});

	it("BUNDLED_SKILLS_DIR exists and every name it enumerated is a directory in it", () => {
		expect(existsSync(BUNDLED_SKILLS_DIR), `missing ${BUNDLED_SKILLS_DIR}`).toBe(true);
		expect(BUNDLED_SKILL_NAMES.size).toBeGreaterThan(0);
		for (const name of BUNDLED_SKILL_NAMES) {
			expect(existsSync(join(BUNDLED_SKILLS_DIR, name)), name).toBe(true);
		}
	});
});

describe("loadBundledSkillNames", () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		warnSpy.mockRestore();
	});

	it("returns the set of subdirectory names when the dir is readable", () => {
		const tmp = mkdtempSync(join(tmpdir(), "rpiv-paths-"));
		try {
			mkdirSync(join(tmp, "skill-a"));
			mkdirSync(join(tmp, "skill-b"));
			writeFileSync(join(tmp, "not-a-dir.txt"), "");
			expect(loadBundledSkillNames(tmp)).toEqual(new Set(["skill-a", "skill-b"]));
			expect(warnSpy).not.toHaveBeenCalled();
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("returns an empty set without throwing on a missing dir", () => {
		expect(loadBundledSkillNames("/nonexistent/rpiv-pi-skills-dir")).toEqual(new Set());
	});

	it("logs a [mono]-prefixed warning that names the unreadable dir", () => {
		// The defect being repro'd: today the IIFE swallows the error into
		// `catch {}`, so the user sees no signal that enumeration failed and
		// every downstream "unknown bundled skill" error is unattributable.
		loadBundledSkillNames("/nonexistent/rpiv-pi-skills-dir");
		expect(warnSpy).toHaveBeenCalledTimes(1);
		const [msg] = warnSpy.mock.calls[0]!;
		expect(msg).toMatch(/^\[mono\]/);
		expect(msg).toContain("/nonexistent/rpiv-pi-skills-dir");
	});
});
