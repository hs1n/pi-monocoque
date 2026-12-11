import { describe, expect, it } from "vitest";
import { PROFILE_NAMES, PROFILES } from "./profiles.js";

describe("PROFILES", () => {
	it("has exactly the two profiles", () => {
		expect([...PROFILE_NAMES]).toEqual(["scout", "worker"]);
		expect(Object.keys(PROFILES).sort()).toEqual(["scout", "worker"]);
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

	it("loads web tools for scout only", () => {
		expect(PROFILES.scout.extensions.some((re) => re.test("/x/@hs1n/rpiv-web-tools/index.ts"))).toBe(true);
		expect(PROFILES.scout.tools).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));
		expect(PROFILES.worker.extensions).toEqual([]);
	});

	it("loads the read-only bash guard for scout only", () => {
		expect(PROFILES.scout.readOnlyBash).toBe(true);
		expect(PROFILES.worker.readOnlyBash).toBe(false);
	});

	it("loads the worker guard for worker only", () => {
		expect(PROFILES.worker.writeGuard).toBe(true);
		expect(PROFILES.scout.writeGuard).toBe(false);
	});
});
