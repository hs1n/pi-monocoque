import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { createMockPi } from "@hs1n/rpiv-test-utils";
import { describe, expect, it } from "vitest";
import {
	BRIEF_DIRS_EVENT as MONO_BRIEF_DIRS_EVENT,
	PROJECT_BRIEF_DIRS as MONO_PROJECT_BRIEF_DIRS,
	findProjectRoot as monoFindProjectRoot,
} from "../../../mono-subagent/briefs.js";
import {
	BRIEF_DIRS_EVENT,
	BUNDLED_BRIEFS_DIR,
	findProjectRoot,
	listBriefNames,
	PROJECT_BRIEF_DIRS,
	registerBriefDirs,
} from "./brief-dirs.js";

describe("registerBriefDirs", () => {
	it("uses the same channel name as mono-subagent", () => {
		expect(BRIEF_DIRS_EVENT).toBe(MONO_BRIEF_DIRS_EVENT);
	});

	it("pushes the bundled briefs directory into a request, synchronously", () => {
		const events = createEventBus();
		registerBriefDirs(createMockPi({ events }).pi);
		const request = { dirs: [] as string[] };
		events.emit(BRIEF_DIRS_EVENT, request);
		expect(request.dirs).toEqual([BUNDLED_BRIEFS_DIR]);
		expect(existsSync(join(BUNDLED_BRIEFS_DIR, "slice-verifier.md"))).toBe(true);
	});

	it("ignores a request without a dirs array", () => {
		const events = createEventBus();
		registerBriefDirs(createMockPi({ events }).pi);
		expect(() => events.emit(BRIEF_DIRS_EVENT, null)).not.toThrow();
		expect(() => events.emit(BRIEF_DIRS_EVENT, { dirs: "x" })).not.toThrow();
	});
});

describe("listBriefNames", () => {
	it("uses the same project directories as mono-subagent", () => {
		expect(PROJECT_BRIEF_DIRS).toEqual(MONO_PROJECT_BRIEF_DIRS);
	});

	it("lists the bundled briefs, plus the project briefs, sorted and without duplicates", () => {
		const cwd = mkdtempSync(join(tmpdir(), "brief-names-"));
		try {
			const bundled = listBriefNames(cwd);
			expect(bundled).toContain("codebase-locator");
			expect(bundled).toContain("slice-verifier");
			for (const dir of PROJECT_BRIEF_DIRS) mkdirSync(join(cwd, dir), { recursive: true });
			mkdirSync(join(cwd, ".rpiv", "briefs"), { recursive: true });
			writeFileSync(join(cwd, ".mono", "briefs", "zz-project.md"), "x");
			writeFileSync(join(cwd, ".mono", "briefs", "slice-verifier.md"), "x");
			writeFileSync(join(cwd, ".rpiv", "briefs", "zz-legacy.md"), "x");
			writeFileSync(join(cwd, ".mono", "briefs", "notes.txt"), "x");
			const names = listBriefNames(cwd);
			expect(names).toEqual([...bundled, "zz-project"].sort());
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	it("lists the project briefs at the git root from a subdirectory, as mono-subagent does", () => {
		const home = mkdtempSync(join(tmpdir(), "brief-root-"));
		try {
			const sub = join(home, "repo", "src", "deep");
			mkdirSync(sub, { recursive: true });
			mkdirSync(join(home, "repo", ".git"));
			mkdirSync(join(home, "repo", ".mono", "briefs"), { recursive: true });
			writeFileSync(join(home, "repo", ".mono", "briefs", "zz-rooted.md"), "x");
			expect(findProjectRoot(sub)).toBe(join(home, "repo"));
			expect(findProjectRoot(sub)).toBe(monoFindProjectRoot(sub));
			expect(findProjectRoot(home)).toBe(monoFindProjectRoot(home));
			expect(listBriefNames(sub)).toContain("zz-rooted");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});
