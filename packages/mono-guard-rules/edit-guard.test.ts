import { describe, expect, it } from "vitest";
import { DEFAULT_EDIT_GUARD_LIMITS, parseEditGuardLimits } from "./edit-guard.js";

describe("parseEditGuardLimits", () => {
	it("returns the defaults for a missing or non-object config", () => {
		expect(parseEditGuardLimits(undefined)).toEqual(DEFAULT_EDIT_GUARD_LIMITS);
		for (const raw of [null, "text", 42, []]) {
			expect(parseEditGuardLimits(raw)).toEqual(DEFAULT_EDIT_GUARD_LIMITS);
		}
	});

	it("reads valid keys", () => {
		expect(parseEditGuardLimits({ maxEditLines: 20, maxWriteLines: 30, maxRepeatedLines: 4 })).toEqual({
			maxEditLines: 20,
			maxWriteLines: 30,
			maxRepeatedLines: 4,
		});
	});

	it("falls back per key for invalid values", () => {
		expect(parseEditGuardLimits({ maxEditLines: "20", maxWriteLines: 0, maxRepeatedLines: 2.5 })).toEqual(
			DEFAULT_EDIT_GUARD_LIMITS,
		);
		// One repeated line is any line: 1 would block every call, so it falls back too.
		expect(parseEditGuardLimits({ maxRepeatedLines: 1 })).toEqual(DEFAULT_EDIT_GUARD_LIMITS);
		expect(parseEditGuardLimits({ maxEditLines: 10, maxWriteLines: -1 })).toEqual({
			...DEFAULT_EDIT_GUARD_LIMITS,
			maxEditLines: 10,
		});
	});
});
