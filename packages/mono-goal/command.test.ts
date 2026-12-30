import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeGoal, GOAL_USAGE, parseGoalCommand } from "./command.js";
import { goalText, parseCriterion, parseTicketText, readTicketGoal } from "./criteria.js";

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
			title: "finish the migration",
			criteria: [{ id: "c1", text: "finish the migration", kind: "judgment" }],
			maxTurns: undefined,
		});
	});

	it("parses --max before the goal text", () => {
		const one = [{ id: "c1", text: "finish it", kind: "judgment" }];
		expect(parseGoalCommand("--max 5 finish it")).toEqual({
			kind: "set",
			title: "finish it",
			criteria: one,
			maxTurns: 5,
		});
		expect(parseGoalCommand("--max=2 finish it")).toEqual({
			kind: "set",
			title: "finish it",
			criteria: one,
			maxTurns: 2,
		});
	});

	it("parses the inline form into a title and criteria with ids in source order", () => {
		expect(parseGoalCommand("--max 4 ship X | tests pass check: `npm test` | docs say why")).toEqual({
			kind: "set",
			title: "ship X",
			criteria: [
				{ id: "c1", text: "tests pass", kind: "command", command: "npm test" },
				{ id: "c2", text: "docs say why", kind: "judgment" },
			],
			maxTurns: 4,
		});
	});

	it("does not split on a | inside backticks", () => {
		const command = parseGoalCommand("ship | logs clean — check: `npm test | grep -v FAIL` | uses `a|b`");
		expect(command).toEqual({
			kind: "set",
			title: "ship",
			criteria: [
				{ id: "c1", text: "logs clean", kind: "command", command: "npm test | grep -v FAIL" },
				{ id: "c2", text: "uses `a|b`", kind: "judgment" },
			],
			maxTurns: undefined,
		});
	});

	it("rejects an empty title or criterion in the inline form", () => {
		for (const args of ["ship ||tests pass", "| tests pass", "ship | tests pass |"]) {
			const command = parseGoalCommand(args);
			expect(command.kind).toBe("error");
			if (command.kind === "error") expect(command.message).toContain("Empty title or criterion");
		}
	});

	it("makes a single segment with a check marker one command criterion", () => {
		expect(parseGoalCommand("tests pass check: `npm test`")).toEqual({
			kind: "set",
			title: "tests pass",
			criteria: [{ id: "c1", text: "tests pass", kind: "command", command: "npm test" }],
			maxTurns: undefined,
		});
	});

	it("parses --ticket with and without --max", () => {
		expect(parseGoalCommand("--ticket .scratch/a/issues/01-x.md")).toEqual({
			kind: "ticket",
			path: ".scratch/a/issues/01-x.md",
			maxTurns: undefined,
		});
		expect(parseGoalCommand("--max 2 --ticket=t.md")).toEqual({ kind: "ticket", path: "t.md", maxTurns: 2 });
		expect(parseGoalCommand("--ticket")).toEqual({ kind: "error", message: `Missing ticket path. ${GOAL_USAGE}` });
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

describe("parseCriterion", () => {
	it("needs check: for a command; a plain trailing backtick span is a judgment", () => {
		expect(parseCriterion("exports `loadSqlite`", "c1")).toEqual({
			id: "c1",
			text: "exports `loadSqlite`",
			kind: "judgment",
		});
		expect(parseCriterion("tests pass - check: `npm test`", "c2")).toEqual({
			id: "c2",
			text: "tests pass",
			kind: "command",
			command: "npm test",
		});
	});
});

const TICKET = `# 07: Ship the loader

**Status:** ready-for-agent

- [ ] exports \`loadSqlite\`
- [x] old item done
- [X] another done item
- [ ] the tests pass, including the slow
  integration suite check: \`npm test\`
    - [ ] a nested item is not a criterion

\`\`\`md
- [ ] an example in a fence is not a criterion
\`\`\`

- [ ] the README names it
`;

describe("parseTicketText", () => {
	it("takes the ticket heading and each open item, in order", () => {
		expect(parseTicketText(TICKET)).toEqual({
			title: "Ship the loader",
			criteria: [
				{ id: "c1", text: "exports `loadSqlite`", kind: "judgment" },
				{
					id: "c2",
					text: "the tests pass, including the slow integration suite",
					kind: "command",
					command: "npm test",
				},
				{ id: "c3", text: "the README names it", kind: "judgment" },
			],
		});
	});

	it("falls back to the first heading", () => {
		expect(parseTicketText("# A plain title\n\n- [ ] one").title).toBe("A plain title");
		expect(parseTicketText("- [ ] one").title).toBeUndefined();
	});
});

describe("readTicketGoal", () => {
	const project = mkdtempSync(join(process.env.HOME ?? "/tmp", "goal-ticket-"));
	mkdirSync(join(project, "issues"));
	writeFileSync(join(project, "issues", "07-ship.md"), TICKET);
	writeFileSync(join(project, "issues", "08-done.md"), "# 08: Done\n\n- [x] all done\n");
	const outside = mkdtempSync(join(process.env.HOME ?? "/tmp", "goal-outside-"));
	writeFileSync(join(outside, "t.md"), "# 09: Away\n\n- [ ] x\n");
	symlinkSync(join(outside, "t.md"), join(project, "link.md"));

	it("reads a ticket inside the project", () => {
		const goal = readTicketGoal("issues/07-ship.md", project);
		expect(goal).toMatchObject({ title: "Ship the loader" });
		if (!("error" in goal)) expect(goal.criteria.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
	});

	it("rejects a path outside the project", () => {
		for (const path of ["../x.md", join(outside, "t.md"), "link.md"]) {
			expect(readTicketGoal(path, project)).toEqual({
				error: `Ticket path is outside the project directory: ${path}`,
			});
		}
	});

	it("rejects a missing file and a file with no open item", () => {
		expect(readTicketGoal("issues/nope.md", project)).toEqual({ error: "Ticket file not found: issues/nope.md" });
		expect(readTicketGoal("issues", project)).toEqual({ error: "Ticket file not found: issues" });
		expect(readTicketGoal("issues/08-done.md", project)).toEqual({
			error: "Ticket has no open `- [ ]` criterion: issues/08-done.md",
		});
	});
});

describe("goalText", () => {
	it("is the title alone for the old one-criterion form, else lists the criteria", () => {
		expect(goalText({ title: "x", criteria: [{ id: "c1", text: "x", kind: "judgment" }] })).toBe("x");
		expect(
			goalText({
				title: "ship",
				criteria: [
					{ id: "c1", text: "tests pass", kind: "command", command: "npm test" },
					{ id: "c2", text: "docs", kind: "judgment" },
				],
			}),
		).toBe("ship\n\nCriteria:\n- c1: tests pass (check: `npm test`)\n- c2: docs");
	});
});
