import { describe, expect, test } from "vitest";
import { formatClock, prefixClock } from "./time-format.js";

describe("formatClock", () => {
	test("pads 24-hour local time", () => {
		expect(formatClock(new Date(2026, 11, 3, 9, 5))).toBe("09:05");
		expect(formatClock(new Date(2026, 11, 3, 14, 33))).toBe("14:33");
		expect(formatClock(new Date(2026, 11, 3, 0, 0))).toBe("00:00");
		expect(formatClock(new Date(2026, 11, 3, 23, 59))).toBe("23:59");
	});
});

describe("prefixClock", () => {
	test("prefixes plain prose inline", () => {
		expect(prefixClock("幫我檢查這個 bug", "14:33")).toBe("[14:33] 幫我檢查這個 bug");
		expect(prefixClock("*inline emphasis*", "14:33")).toBe("[14:33] *inline emphasis*");
	});

	test("puts the label above Markdown blocks and leading whitespace", () => {
		expect(prefixClock("# Title", "14:33")).toBe("[14:33]\n\n# Title");
		expect(prefixClock("```ts\nconst x = 1;\n```", "14:33")).toBe("[14:33]\n\n```ts\nconst x = 1;\n```");
		expect(prefixClock("- item", "14:33")).toBe("[14:33]\n\n- item");
		expect(prefixClock("1. item", "14:33")).toBe("[14:33]\n\n1. item");
		expect(prefixClock("> quote", "14:33")).toBe("[14:33]\n\n> quote");
		expect(prefixClock("| a | b |", "14:33")).toBe("[14:33]\n\n| a | b |");
		expect(prefixClock("---\nrest", "14:33")).toBe("[14:33]\n\n---\nrest");
		expect(prefixClock("\nhello", "14:33")).toBe("[14:33]\n\n\nhello");
	});

	test("leaves empty input unchanged", () => {
		expect(prefixClock("", "14:33")).toBe("");
	});
});
