import { describe, expect, it } from "vitest";
import {
	DEFAULT_BASH_GUARD_CONFIG,
	malformedBashGuardConfigWarning,
	parseBashGuardConfig,
	STRICT_BASH_GUARD_CONFIG,
} from "./index.js";

describe("parseBashGuardConfig", () => {
	it("gives the defaults for a missing config", () => {
		expect(parseBashGuardConfig(undefined)).toEqual(DEFAULT_BASH_GUARD_CONFIG);
		expect(parseBashGuardConfig({})).toEqual(DEFAULT_BASH_GUARD_CONFIG);
		expect(DEFAULT_BASH_GUARD_CONFIG.protectedBranches).toEqual(["main", "master"]);
	});

	it("gives the strict value for a config that is not an object", () => {
		for (const raw of [null, "x", 3, [true]]) {
			expect(parseBashGuardConfig(raw)).toEqual(STRICT_BASH_GUARD_CONFIG);
		}
		expect(STRICT_BASH_GUARD_CONFIG).toEqual({
			enabled: true,
			allowBranchPush: false,
			protectedBranches: ["main", "master"],
			autoContinue: true,
		});
	});

	it("words the warning for a file that does not parse", () => {
		const warning = malformedBashGuardConfigWarning("/home/u/.config/mono-bash-guard/config.json");
		expect(warning).toContain("/home/u/.config/mono-bash-guard/config.json");
		expect(warning).toContain("git push is blocked until you fix it");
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
