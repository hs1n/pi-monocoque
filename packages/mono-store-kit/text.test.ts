import { describe, expect, it } from "vitest";
import { clean } from "./index.js";

describe("clean", () => {
	it("turns C0/C1 controls and DEL into spaces, so no terminal escape survives", () => {
		expect(clean("a\u001b[31mb\u007fc\u009bd")).toBe("a [31mb c d");
	});

	it("removes format characters and variation selectors, so no text is hidden", () => {
		expect(clean("\u202eirrelevant\u200c\u200b")).toBe("irrelevant");
		expect(clean("x\uFE0Fy")).toBe("xy");
	});

	it("collapses whitespace runs, including line and paragraph separators, and trims", () => {
		expect(clean("  a\n\tb\u2028c\u2029d  ")).toBe("a b c d");
		expect(clean("plain 'text' stays")).toBe("plain 'text' stays");
	});
});
