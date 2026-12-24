import { describe, expect, it } from "vitest";
import { describeGoal, GOAL_USAGE, parseGoalCommand } from "./command.js";

describe("parseGoalCommand", () => {
	it("returns status for an empty argument and clear for off words", () => {
		expect(parseGoalCommand("")).toEqual({ kind: "status" });
		expect(parseGoalCommand("   ")).toEqual({ kind: "status" });
		expect(parseGoalCommand("off")).toEqual({ kind: "clear" });
		expect(parseGoalCommand(" CLEAR ")).toEqual({ kind: "clear" });
		expect(parseGoalCommand("none")).toEqual({ kind: "clear" });
	});

	it("sets a goal from plain text", () => {
		expect(parseGoalCommand("finish the migration")).toEqual({
			kind: "set",
			text: "finish the migration",
			maxTurns: undefined,
		});
	});

	it("parses --max before the goal text", () => {
		expect(parseGoalCommand("--max 5 finish it")).toEqual({ kind: "set", text: "finish it", maxTurns: 5 });
		expect(parseGoalCommand("--max=2 finish it")).toEqual({ kind: "set", text: "finish it", maxTurns: 2 });
	});

	it("rejects invalid --max forms and missing goal text", () => {
		expect(parseGoalCommand("--max 0 finish")).toEqual({
			kind: "error",
			message: `--max must be a positive integer. ${GOAL_USAGE}`,
		});
		expect(parseGoalCommand("--max two finish")).toEqual({
			kind: "error",
			message: `--max must be a positive integer. ${GOAL_USAGE}`,
		});
		expect(parseGoalCommand("--max")).toEqual({
			kind: "error",
			message: `Invalid --max value. ${GOAL_USAGE}`,
		});
		expect(parseGoalCommand("--max 3")).toEqual({
			kind: "error",
			message: `Missing goal text. ${GOAL_USAGE}`,
		});
	});
});

describe("describeGoal", () => {
	it("describes status, progress and the exhausted goal", () => {
		expect(describeGoal(null)).toBe(`No active goal. ${GOAL_USAGE}`);
		expect(describeGoal({ text: "x", maxTurns: 3, continuations: 1, status: "active" })).toBe(
			"Goal (1/3 continuations): x",
		);
		expect(describeGoal({ text: "x", maxTurns: 1, continuations: 1, status: "exhausted" })).toBe(
			"Goal not met after 1 continuation: x",
		);
		expect(describeGoal({ text: "x", maxTurns: 3, continuations: 3, status: "exhausted" })).toBe(
			"Goal not met after 3 continuations: x",
		);
	});
});
