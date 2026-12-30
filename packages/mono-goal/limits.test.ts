import { describe, expect, it } from "vitest";
import { canRevive, evaluateStops, type LimitGoal, type LimitVerdict, limitReason, type ReviveGoal } from "./limits.js";

/** A goal with the default limits: 3 continuations, 2 attempts, 2 stale checks, no cost limit. */
function goal(patch: Partial<LimitGoal> = {}): LimitGoal {
	return {
		maxTurns: 3,
		continuations: 0,
		costUsed: 0,
		maxAttempts: 2,
		maxStaleRuns: 2,
		attempts: {},
		staleRuns: 0,
		stopOnRegression: true,
		...patch,
	};
}

const fail = (id: string, more: Partial<LimitVerdict> = {}): LimitVerdict => ({ id, verdict: "fail", ...more });
const names = (g: LimitGoal, verdicts: LimitVerdict[], judge: "failed" | "skipped" | "ran" = "ran") =>
	evaluateStops(g, verdicts, { judge }).stops.map((stop) => stop.name);

describe("evaluateStops", () => {
	it("names every limit that holds, in stop order", () => {
		const all = goal({
			continuations: 3,
			costUsed: 2,
			maxCostUsd: 1,
			attempts: { c1: 2 },
			staleRuns: 1,
			failing: ["c1"],
		});
		const { stops } = evaluateStops(all, [fail("c1", { regression: true })], { judge: "ran" });
		expect(stops.map((stop) => stop.name)).toEqual([
			"regression",
			"cost",
			"attempts",
			"no progress",
			"continuations",
		]);
		expect(limitReason(stops, "c1 (regression): x")).toBe(
			"regression: c1 passed before and now fails (also: cost, attempts, no progress, continuations). Open: c1 (regression): x",
		);
	});

	it.each([
		// [what, goal patch, verdicts, expected stops]
		["no limit at the first check", {}, [fail("c1")], []],
		["regression", {}, [fail("c1", { regression: true })], ["regression"]],
		["no regression stop when it is off", { stopOnRegression: false }, [fail("c1", { regression: true })], []],
		["cost just below the limit", { costUsed: 0.99, maxCostUsd: 1 }, [fail("c1")], []],
		["cost at the limit", { costUsed: 1, maxCostUsd: 1 }, [fail("c1")], ["cost"]],
		["attempts one below the default", { attempts: { c1: 1 } }, [fail("c1")], []],
		["attempts at the default", { attempts: { c1: 2 } }, [fail("c1")], ["attempts"]],
		["attempts of a criterion that passed now", { attempts: { c1: 2 } }, [fail("c2")], []],
		[
			"attempts of a criterion only the user can fix",
			{ attempts: { c1: 2 } },
			[fail("c1", { needsUser: true }), fail("c2")],
			[],
		],
		["no progress one below the default", { failing: ["c1"], staleRuns: 0 }, [fail("c1")], []],
		["no progress at the default", { failing: ["c1"], staleRuns: 1 }, [fail("c1")], ["no progress"]],
		["fewer failed criteria reset no progress", { failing: ["c1", "c2"], staleRuns: 1 }, [fail("c1")], []],
		["continuations one below the default", { continuations: 2 }, [fail("c1")], []],
		["continuations at the default", { continuations: 3 }, [fail("c1")], ["continuations"]],
	] as Array<[string, Partial<LimitGoal>, LimitVerdict[], string[]]>)("%s", (_what, patch, verdicts, expected) => {
		expect(names(goal(patch), verdicts)).toEqual(expected);
	});

	it("counts no progress only at a full check, from the first full check as the base", () => {
		const first = evaluateStops(goal(), [fail("c1")], { judge: "ran" }).counters;
		expect(first).toEqual({ staleRuns: 0, failing: ["c1"], latestFixable: ["c1"] });
		const second = evaluateStops(goal({ failing: ["c1"] }), [fail("c1")], { judge: "ran" }).counters;
		expect(second.staleRuns).toBe(1);
		const skipped = evaluateStops(goal({ failing: ["c1"], staleRuns: 5 }), [fail("c2")], { judge: "skipped" });
		expect(skipped.stops).toEqual([]);
		expect(skipped.counters).toEqual({ staleRuns: 5, failing: ["c1"], latestFixable: ["c2"] });
	});

	it("applies only the regression and the cost when the judge failed, and keeps the counters", () => {
		const spent = goal({
			attempts: { c1: 2 },
			continuations: 3,
			failing: ["c1"],
			staleRuns: 1,
			latestFixable: ["c1"],
		});
		const result = evaluateStops(spent, [fail("c1")], { judge: "failed" });
		expect(result.stops).toEqual([]);
		expect(result.counters).toEqual({ staleRuns: 1, failing: ["c1"], latestFixable: ["c1"] });
		expect(names({ ...spent, costUsed: 1, maxCostUsd: 1 }, [fail("c1", { regression: true })], "failed")).toEqual([
			"regression",
			"cost",
		]);
	});

	it("applies only the cost when the judge was skipped and nothing the agent can fix failed", () => {
		const spent = goal({ continuations: 3, failing: ["c1"], staleRuns: 1 });
		const none = evaluateStops(spent, [{ id: "c1", verdict: "pass" }], { judge: "skipped" });
		expect(none.stops).toEqual([]);
		expect(none.counters).toEqual({ staleRuns: 1, failing: ["c1"], latestFixable: [] });
		expect(names({ ...spent, costUsed: 1, maxCostUsd: 1 }, [], "skipped")).toEqual(["cost"]);
	});

	it("gives no limit stop at a full check where only the user can fix what failed, and a new base", () => {
		const spent = goal({ continuations: 3, costUsed: 2, maxCostUsd: 1, failing: ["c1"], staleRuns: 1 });
		const result = evaluateStops(spent, [fail("c1", { needsUser: true })], { judge: "ran" });
		expect(result.stops).toEqual([]);
		expect(result.counters).toEqual({ staleRuns: 0, failing: undefined, latestFixable: undefined });
	});

	it("does not change the goal", () => {
		const g = goal({ failing: ["c1"], staleRuns: 1, attempts: { c1: 1 } });
		const before = JSON.stringify(g);
		evaluateStops(g, [fail("c1")], { judge: "ran" });
		expect(JSON.stringify(g)).toBe(before);
	});
});

describe("canRevive", () => {
	const blocked = (patch: Partial<ReviveGoal> = {}): ReviveGoal => ({
		status: "blocked",
		stopLimits: ["attempts"],
		attempts: { c1: 1 },
		maxAttempts: 2,
		continuations: 2,
		maxTurns: 3,
		latestFixable: ["c1"],
		...patch,
	});

	it.each([
		["an attempts stop that the give-back lifts", {}, true],
		["a continuations stop that the give-back lifts", { stopLimits: ["continuations"] }, true],
		["both, lifted", { stopLimits: ["attempts", "continuations"] }, true],
		["an active goal", { status: "active" }, false],
		["a block for the user", { stopLimits: undefined }, false],
		["a regression stop", { stopLimits: ["regression"] }, false],
		["a cost stop with an attempts stop", { stopLimits: ["attempts", "cost"] }, false],
		["a no progress stop", { stopLimits: ["no progress"] }, false],
		["attempts still spent", { attempts: { c1: 2 } }, false],
		["continuations still at the limit", { continuations: 3 }, false],
		[
			"attempts read from the last full check without a latest one",
			{ latestFixable: undefined, failing: ["c1"], attempts: { c1: 2 } },
			false,
		],
	] as Array<[string, Partial<ReviveGoal>, boolean]>)("%s", (_what, patch, expected) => {
		expect(canRevive(blocked(patch))).toBe(expected);
	});
});
