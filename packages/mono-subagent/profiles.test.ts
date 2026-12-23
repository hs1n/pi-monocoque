import { describe, expect, it } from "vitest";
import { BASH_GUARD_EXTENSION_NAME } from "./bash-guard.js";
import { PROFILE_NAMES, PROFILES } from "./profiles.js";
import { WORKER_GUARD_EXTENSION_NAME } from "./worker-guard.js";

describe("PROFILES", () => {
	it("has exactly the three profiles", () => {
		expect([...PROFILE_NAMES]).toEqual(["scout", "reviewer", "worker"]);
		expect(Object.keys(PROFILES).sort()).toEqual(["reviewer", "scout", "worker"]);
	});

	it("gives write tools only to worker", () => {
		for (const profile of PROFILE_NAMES) {
			const writes = PROFILES[profile].tools.some((t) => t === "edit" || t === "write");
			expect(writes, profile).toBe(profile === "worker");
		}
	});

	it("loads a profile prompt for every profile", () => {
		for (const profile of PROFILE_NAMES) {
			expect(PROFILES[profile].prompt).toMatch(new RegExp(`You are an? ${profile.toUpperCase()} subagent`));
		}
	});

	it("never loads this package into a child", () => {
		for (const profile of PROFILE_NAMES) {
			for (const re of PROFILES[profile].extensions) {
				expect(re.test("/x/packages/mono-subagent/index.ts")).toBe(false);
			}
		}
	});

	it("loads web tools for scout and reviewer only", () => {
		for (const name of ["scout", "reviewer"] as const) {
			expect(PROFILES[name].extensions.some((re) => re.test("/x/@hs1n/rpiv-web-tools/index.ts"))).toBe(true);
			expect(PROFILES[name].tools).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));
		}
		expect(PROFILES.worker.extensions).toEqual([]);
	});

	it("declares the read-only bash guard for scout and reviewer only", () => {
		expect(PROFILES.scout.guard.name).toBe(BASH_GUARD_EXTENSION_NAME);
		expect(PROFILES.reviewer.guard.name).toBe(BASH_GUARD_EXTENSION_NAME);
		expect(PROFILES.scout.guard.path).toBe(`<inline:${BASH_GUARD_EXTENSION_NAME}>`);
		expect(PROFILES.scout.guard.enabled({ workerGuard: false })).toBe(true);
	});

	it("declares the worker guard for worker only, with the workerGuard switch", () => {
		expect(PROFILES.worker.guard.name).toBe(WORKER_GUARD_EXTENSION_NAME);
		expect(PROFILES.worker.guard.path).toBe(`<inline:${WORKER_GUARD_EXTENSION_NAME}>`);
		expect(PROFILES.worker.guard.enabled({})).toBe(true);
		expect(PROFILES.worker.guard.enabled({ workerGuard: false })).toBe(false);
		expect(PROFILES.scout.guard.name).not.toBe(WORKER_GUARD_EXTENSION_NAME);
		expect(PROFILES.reviewer.guard.name).not.toBe(WORKER_GUARD_EXTENSION_NAME);
	});
});
