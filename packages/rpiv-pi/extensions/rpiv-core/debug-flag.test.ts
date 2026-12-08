import { createMockPi } from "@hs1n/rpiv-test-utils";
import { describe, expect, it } from "vitest";
import { FLAG_DEBUG, LEGACY_FLAG_DEBUG } from "./constants.js";
import { isDebugFlagSet, registerDebugFlags } from "./debug-flag.js";

describe("debug flags", () => {
	it("registers --mono-debug and its old name --rpiv-debug", () => {
		const { pi, captured } = createMockPi();
		registerDebugFlags(pi);
		expect([...captured.flags.keys()]).toEqual([FLAG_DEBUG, LEGACY_FLAG_DEBUG]);
	});

	it("is off when neither flag is set", () => {
		const { pi } = createMockPi();
		expect(isDebugFlagSet(pi)).toBe(false);
	});

	it.each([FLAG_DEBUG, LEGACY_FLAG_DEBUG])("is on when --%s is set", (name) => {
		const { pi, captured } = createMockPi();
		captured.flags.set(name, true);
		expect(isDebugFlagSet(pi)).toBe(true);
	});
});
