import { createMockPi } from "@hs1n/rpiv-test-utils";
import { describe, expect, it } from "vitest";
import { FLAG_DEBUG } from "./constants.js";
import { isDebugFlagSet, registerDebugFlags } from "./debug-flag.js";

describe("debug flag", () => {
	it("registers only --mono-debug", () => {
		const { pi, captured } = createMockPi();
		registerDebugFlags(pi);
		expect([...captured.flags.keys()]).toEqual([FLAG_DEBUG]);
	});

	it("is off when the flag is not set", () => {
		const { pi } = createMockPi();
		expect(isDebugFlagSet(pi)).toBe(false);
	});

	it("is on when --mono-debug is set", () => {
		const { pi, captured } = createMockPi();
		captured.flags.set(FLAG_DEBUG, true);
		expect(isDebugFlagSet(pi)).toBe(true);
	});

	it("ignores the old name --rpiv-debug", () => {
		const { pi, captured } = createMockPi();
		captured.flags.set("rpiv-debug", true);
		expect(isDebugFlagSet(pi)).toBe(false);
	});
});
