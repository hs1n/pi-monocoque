import { describe, expect, test } from "vitest";
import { addUsage, EMPTY_SESSION_USAGE, sumSessionUsage } from "./session-usage.js";

const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0, cost = 0) => ({
	input,
	output,
	cacheRead,
	cacheWrite,
	totalTokens: input + output + cacheRead + cacheWrite,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
});

describe("sumSessionUsage", () => {
	test("an empty session spends nothing", () => {
		expect(sumSessionUsage([])).toEqual(EMPTY_SESSION_USAGE);
	});

	test("sums assistant and toolResult usage, extension usage entries, compaction and branch summaries", () => {
		const total = sumSessionUsage([
			{ type: "message", message: { role: "user", content: "hi" } },
			{ type: "message", message: { role: "assistant", usage: usage(10, 5, 3, 2, 0.25) } },
			{ type: "message", message: { role: "toolResult", usage: usage(4, 1, 0, 0, 0.05) } },
			{ type: "usage", kind: "subagent", usage: usage(100, 50, 0, 0, 1.5) },
			{ type: "usage", kind: "advisor", usage: usage(20, 10, 0, 0, 0.3) },
			{ type: "compaction", usage: usage(30, 5, 0, 0, 0.4) },
			{ type: "branch_summary", usage: usage(1, 1, 0, 0, 0.01) },
			{ type: "custom", customType: "other", data: { usage: usage(999, 999) } },
			null,
			"garbage",
		]);
		expect(total).toEqual({
			input: 165,
			output: 72,
			cacheRead: 3,
			cacheWrite: 2,
			totalTokens: 242,
			cost: 2.51,
		});
	});

	test("a fork that copied the entries starts from the copied total", () => {
		const copied = [
			{ type: "message", message: { role: "assistant", usage: usage(10, 5, 0, 0, 0.2) } },
			{ type: "usage", kind: "subagent", usage: usage(100, 50, 0, 0, 1.0) },
		];
		expect(sumSessionUsage(copied)).toMatchObject({ totalTokens: 165, cost: 1.2 });
		// A new session starts from zero.
		expect(sumSessionUsage([])).toEqual(EMPTY_SESSION_USAGE);
	});

	test("ignores malformed usage values", () => {
		const total = addUsage as unknown as (total: unknown, usage: unknown) => void;
		const aggregate = { ...EMPTY_SESSION_USAGE };
		total(aggregate, { input: "x", output: Number.NaN, cost: { total: null } });
		expect(aggregate).toEqual(EMPTY_SESSION_USAGE);
	});
});
