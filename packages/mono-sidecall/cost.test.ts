import { describe, expect, it } from "vitest";
import { costSince, entryCost } from "./cost.js";

const usage = (total: number) => ({ cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } });
const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

const entries = [
	{ type: "message", timestamp: at(1), message: { role: "assistant", usage: usage(0.1) } },
	{
		type: "message",
		timestamp: at(2),
		message: { role: "toolResult", usage: usage(0.02), details: { usage: usage(9) } },
	},
	{ type: "usage", timestamp: at(3), kind: "goal", usage: usage(0.003) },
	{ type: "compaction", timestamp: at(4), usage: usage(0.0004) },
	{ type: "branch_summary", timestamp: at(5), usage: usage(0.00005) },
	// Copies of a usage entry: never added.
	{ type: "custom_message", timestamp: at(6), details: { usage: usage(5), cost: 5 } },
	{ type: "message", timestamp: at(7), message: { role: "user", usage: usage(7) } },
];

describe("costSince", () => {
	it("adds the four sources and never details.usage or details.cost", () => {
		const result = costSince(entries, at(0));
		expect(result.cost).toBeCloseTo(0.12345, 10);
		expect(result.newest).toBe(at(7));
	});

	it("adds only the entries after the cutoff, and the cutoff entry once", () => {
		const first = costSince(entries.slice(0, 3), at(0));
		expect(first.cost).toBeCloseTo(0.123, 10);
		expect(first.newest).toBe(at(3));
		const next = costSince(entries, first.newest!);
		expect(next.cost).toBeCloseTo(0.00045, 10);
		expect(costSince(entries, at(7))).toEqual({ cost: 0 });
	});

	it("counts a missing or bad cost as 0 and skips an entry with no time", () => {
		expect(entryCost({ type: "message", message: { role: "assistant" } })).toBe(0);
		expect(entryCost({ type: "usage", usage: { cost: { total: "1" } } })).toBe(0);
		expect(entryCost({ type: "usage", usage: { cost: { total: -1 } } })).toBe(0);
		expect(entryCost({ type: "usage", usage: { cost: { total: Number.NaN } } })).toBe(0);
		expect(costSince([{ type: "usage", usage: usage(1) }], at(0))).toEqual({ cost: 0 });
	});
});
