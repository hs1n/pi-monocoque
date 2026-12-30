import { describe, expect, it } from "vitest";
import { DEFAULT_BASH_GUARD_CONFIG, parseBashGuardConfig } from "./index.js";

describe("parseBashGuardConfig", () => {
	it("gives the defaults for a missing or non-object config", () => {
		for (const raw of [undefined, null, "x", 3, [true]]) {
			expect(parseBashGuardConfig(raw)).toEqual(DEFAULT_BASH_GUARD_CONFIG);
		}
		expect(DEFAULT_BASH_GUARD_CONFIG.protectedBranches).toEqual(["main", "master"]);
	});

	it("reads each key, and falls back one key at a time", () => {
		expect(
			parseBashGuardConfig({
				enabled: false,
				allowBranchPush: "no",
				protectedBranches: [" develop ", "release/*"],
				autoContinue: false,
			}),
		).toEqual({
			enabled: false,
			allowBranchPush: true,
			protectedBranches: ["develop", "release/*"],
			autoContinue: false,
		});
	});

	it("drops a branch list with one bad entry", () => {
		expect(parseBashGuardConfig({ protectedBranches: ["develop", ""] }).protectedBranches).toEqual([
			"main",
			"master",
		]);
		expect(parseBashGuardConfig({ protectedBranches: [] }).protectedBranches).toEqual([]);
	});
});
