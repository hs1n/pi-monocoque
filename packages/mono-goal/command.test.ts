import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIMITS, openDesk } from "@hs1n/mono-desk-store";
import { describe, expect, it } from "vitest";
import { defaultWorkstream, describeGoal, GOAL_USAGE, parseGoalCommand, slugify } from "./command.js";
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
			message: `--max must be a whole number from 1 to 1000. ${GOAL_USAGE}`,
		});
		expect(parseGoalCommand("--max two finish")).toEqual({
			kind: "error",
			message: `--max must be a whole number from 1 to 1000. ${GOAL_USAGE}`,
		});
		expect(parseGoalCommand("--max")).toEqual({
			kind: "error",
			message: `Invalid --max value. ${GOAL_USAGE}`,
		});
		expect(parseGoalCommand("--max 1001 finish")).toMatchObject({ kind: "error" });
		expect(parseGoalCommand("--max 1000 finish")).toMatchObject({ kind: "set", maxTurns: 1000 });
		expect(parseGoalCommand("--max 3")).toEqual({
			kind: "error",
			message: `Missing goal text. ${GOAL_USAGE}`,
		});
	});
});

describe("parseGoalCommand edge cases", () => {
	const errorOf = (args: string) => {
		const command = parseGoalCommand(args);
		expect(command.kind).toBe("error");
		return command.kind === "error" ? command.message : "";
	};

	it("rejects an empty or blank command", () => {
		for (const args of ["tests pass check: ``", "tests pass check: `  `", "ship | tests pass check: `` | docs"]) {
			expect(errorOf(args)).toContain("mpty command");
		}
	});

	it("needs check: after the start or a space", () => {
		expect(parseGoalCommand("ship | uses pre-check: `x`")).toMatchObject({
			kind: "set",
			criteria: [{ id: "c1", text: "uses pre-check: `x`", kind: "judgment" }],
		});
		expect(errorOf("ship | tests pass -check: `npm test`")).toContain("check: `<cmd>` at the end");
		expect(parseGoalCommand("ship | tests pass — check: `npm test`")).toMatchObject({
			criteria: [{ id: "c1", text: "tests pass", kind: "command", command: "npm test" }],
		});
	});

	it("names the expected form for a near-miss marker", () => {
		for (const criterion of [
			"tests pass check: ``npm test``",
			"tests pass check: `npm test`.",
			"tests pass (check: `npm test`)",
			"a check: `x` and check: `y`",
			"tests pass check: `npm test",
		]) {
			expect(errorOf(`ship | ${criterion}`)).toContain("a command marker must be check: `<cmd>` at the end");
		}
	});

	it("rejects an unclosed backtick instead of merging criteria", () => {
		expect(errorOf("ship | uses `a | docs")).toContain("A backtick span is not closed");
		expect(errorOf("uses `a")).toContain("A backtick span is not closed");
	});

	it("matches backtick runs of equal length", () => {
		expect(parseGoalCommand("ship | uses ``a|b`` | docs")).toMatchObject({
			criteria: [
				{ id: "c1", text: "uses ``a|b``", kind: "judgment" },
				{ id: "c2", text: "docs", kind: "judgment" },
			],
		});
		expect(parseGoalCommand("ship | uses ``a`|`b`` | docs")).toMatchObject({
			criteria: [{ text: "uses ``a`|`b``" }, { text: "docs" }],
		});
	});

	it("rejects a command marker in the title", () => {
		expect(errorOf("ship check: `npm test` | docs")).toContain("has a command marker");
	});

	it("takes --max and --ticket in either order and names an unknown flag", () => {
		expect(parseGoalCommand("--ticket t.md --max 2")).toEqual({ kind: "ticket", path: "t.md", maxTurns: 2 });
		expect(parseGoalCommand("--ticket my notes/t.md --max=2")).toEqual({
			kind: "ticket",
			path: "my notes/t.md",
			maxTurns: 2,
		});
		expect(parseGoalCommand("--ticket --max 2")).toEqual({
			kind: "error",
			message: `Missing ticket path. ${GOAL_USAGE}`,
		});
		expect(errorOf("--maxx 2 finish")).toBe(`Unknown flag --maxx. ${GOAL_USAGE}`);
		expect(errorOf("--max-turns 2 finish")).toBe(`Unknown flag --max-turns. ${GOAL_USAGE}`);
		expect(errorOf("--max 2 --json finish")).toBe(`Unknown flag --json. ${GOAL_USAGE}`);
		expect(errorOf("--max 2 --max 3 finish")).toContain("--max is given twice");
		expect(errorOf("--max-cost 1 --max-cost 2 finish")).toContain("--max-cost is given twice");
		expect(errorOf("--constructor 2 finish")).toBe(`Unknown flag --constructor. ${GOAL_USAGE}`);
		expect(errorOf("--toString 2 finish")).toBe(`Unknown flag --toString. ${GOAL_USAGE}`);
		expect(errorOf("--ticket t.md --max 2 ship it")).toContain(
			"Unexpected text after the flags of --ticket: ship it",
		);
		expect(parseGoalCommand("add a --json flag")).toMatchObject({ kind: "set", title: "add a --json flag" });
	});

	it("says in the usage that a literal | goes inside backticks", () => {
		expect(GOAL_USAGE).toContain("A literal | goes inside backticks");
	});
});

describe("the limit flags", () => {
	const errorOf = (args: string) => {
		const command = parseGoalCommand(args);
		expect(command.kind).toBe("error");
		return command.kind === "error" ? command.message : "";
	};
	it("parses --max-attempts, --max-stale and --max-cost before the goal text and the ticket", () => {
		expect(parseGoalCommand("--max-attempts 4 --max-stale=3 --max-cost 0.5 finish")).toEqual({
			kind: "set",
			title: "finish",
			criteria: [{ id: "c1", text: "finish", kind: "judgment" }],
			maxAttempts: 4,
			maxStaleRuns: 3,
			maxCostUsd: 0.5,
		});
		expect(parseGoalCommand("--ticket t.md --max-cost=2 --max 5")).toEqual({
			kind: "ticket",
			path: "t.md",
			maxCostUsd: 2,
			maxTurns: 5,
		});
		// A flag after the goal text is text.
		expect(parseGoalCommand("finish --max-cost 1")).toMatchObject({ kind: "set", title: "finish --max-cost 1" });
	});

	it("refuses a limit that is not positive or above the store cap", () => {
		for (const bad of ["0", "-1", "1.5", "x", "1001"]) {
			expect(errorOf(`--max-attempts ${bad} finish`)).toContain(
				"--max-attempts must be a whole number from 1 to 1000",
			);
			expect(errorOf(`--max-stale ${bad} finish`)).toContain("--max-stale must be a whole number from 1 to 1000");
		}
		for (const bad of ["0", "-1", "x", "1e3", "Infinity", "1000001"]) {
			expect(errorOf(`--max-cost ${bad} finish`)).toContain("--max-cost must be a number of US dollars above 0");
		}
		expect(errorOf("--max-cost")).toContain("Invalid --max-cost value");
	});

	it("parses --no-stop-on-regression as a switch, before the goal text and around the ticket", () => {
		expect(parseGoalCommand("--no-stop-on-regression --max 2 finish")).toEqual({
			kind: "set",
			title: "finish",
			criteria: [{ id: "c1", text: "finish", kind: "judgment" }],
			maxTurns: 2,
			stopOnRegression: false,
		});
		expect(parseGoalCommand("--no-stop-on-regression --ticket t.md")).toEqual({
			kind: "ticket",
			path: "t.md",
			stopOnRegression: false,
		});
		expect(parseGoalCommand("--ticket t.md --no-stop-on-regression")).toEqual({
			kind: "ticket",
			path: "t.md",
			stopOnRegression: false,
		});
		expect(parseGoalCommand("finish")).not.toHaveProperty("stopOnRegression");
		expect(errorOf("--no-stop-on-regression=x finish")).toBe(`--no-stop-on-regression takes no value. ${GOAL_USAGE}`);
		expect(errorOf("--no-stop-on-regression --no-stop-on-regression finish")).toContain("given twice");
		expect(errorOf("--no-stop-on-regression")).toContain("Missing goal text");
	});
});

describe("describeGoal", () => {
	it("describes status, progress and the blocked goal", () => {
		expect(describeGoal(null)).toBe(`No active goal. ${GOAL_USAGE}`);
		expect(describeGoal({ text: "x", maxTurns: 3, continuations: 1, status: "active" })).toBe(
			"Goal (1/3 continuations, no cost limit): x",
		);
		expect(
			describeGoal({
				text: "x",
				maxTurns: 3,
				continuations: 0,
				status: "blocked",
				blockedReason: "c1 (unknown): r",
			}),
		).toBe(
			"Goal blocked (0/3 continuations, no cost limit), it needs the user: c1 (unknown): r. Set the goal again after the fix, or run /goal resume <workstream>: x",
		);
		const blocked = {
			text: "x",
			maxTurns: 3,
			continuations: 0,
			status: "blocked" as const,
			blockedReason: "r",
			workstream: "api",
		};
		expect(describeGoal(blocked)).toBe(
			"Goal blocked (0/3 continuations, no cost limit, workstream api), it needs the user: r. Set the goal again after the fix, or run /goal resume api: x",
		);
		expect(describeGoal({ ...blocked, decisionId: 7 })).toBe(
			"Goal blocked (0/3 continuations, no cost limit, workstream api), waiting on desk decision #7, it needs the user: r. Answer desk decision #7 with /desk: x",
		);
		expect(describeGoal({ ...blocked, decisionId: 7 }, false)).toBe(
			"Goal blocked (0/3 continuations, no cost limit, workstream api), waiting on desk decision #7, it needs the user: r. Run /goal resume api to continue with the same limits, or /goal off to stop the goal: x",
		);
	});

	it("shows the cost and the attempts of each failing criterion", () => {
		const base = { text: "x", maxTurns: 3, continuations: 2, status: "active" as const };
		expect(describeGoal({ ...base, costUsed: 0.004 })).toBe(
			"Goal (2/3 continuations, cost $0.0040, no cost limit): x",
		);
		expect(
			describeGoal({
				...base,
				costUsed: 0.25,
				maxCostUsd: 1,
				maxAttempts: 2,
				attempts: { c1: 2, c3: 1 },
				failing: ["c1", "c2"],
			}),
		).toBe("Goal (2/3 continuations, cost $0.25/$1.00, attempts c1 2/2 c2 0/2): x");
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

describe("parseTicketText edge cases", () => {
	it("drops a BOM and reads CRLF lines", () => {
		const parsed = parseTicketText("\uFEFF# 01: Crlf\r\n\r\n- [ ] one\r\n- [ ] two check: `npm test`\r\n");
		expect(parsed).toEqual({
			title: "Crlf",
			criteria: [
				{ id: "c1", text: "one", kind: "judgment" },
				{ id: "c2", text: "two", kind: "command", command: "npm test" },
			],
		});
	});

	it("skips a ~~~ fence and closes a fence only on the same character and length", () => {
		const text = [
			"- [ ] one",
			"~~~",
			"- [ ] in a tilde fence",
			"```",
			"- [ ] a backtick line does not close a tilde fence",
			"~~~",
			"````md",
			"```",
			"- [ ] a shorter run does not close it",
			"````",
			"- [ ] two",
		].join("\n");
		expect(parseTicketText(text).criteria.map((c) => c.text)).toEqual(["one", "two"]);
	});

	it("does not open a fence on inline code with backticks in the info string", () => {
		expect(parseTicketText("```x```\n- [ ] one").criteria.map((c) => c.text)).toEqual(["one"]);
	});

	it("gives an error for an invalid or empty command marker", () => {
		expect(parseTicketText("- [ ] one check: ``").error).toContain("empty command");
		expect(parseTicketText("- [ ] one (check: `x`)").error).toContain("check: `<cmd>`");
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

	it("rejects a symlinked directory that leaves the project and accepts an absolute path inside it", () => {
		symlinkSync(outside, join(project, "linked"));
		expect(readTicketGoal("linked/t.md", project)).toEqual({
			error: "Ticket path is outside the project directory: linked/t.md",
		});
		expect(readTicketGoal(join(project, "issues", "07-ship.md"), project)).toMatchObject({
			title: "Ship the loader",
		});
	});

	it("returns a read error instead of throwing", () => {
		if (process.getuid?.() === 0) return;
		const locked = join(project, "issues", "09-locked.md");
		writeFileSync(locked, "- [ ] x\n");
		chmodSync(locked, 0o000);
		try {
			const result = readTicketGoal("issues/09-locked.md", project);
			expect(result).toMatchObject({ error: expect.stringContaining("Cannot read ticket issues/09-locked.md:") });
		} finally {
			chmodSync(locked, 0o644);
		}
	});

	it("returns a marker error from the ticket", () => {
		writeFileSync(join(project, "issues", "10-bad.md"), "- [ ] x check: `  `\n");
		expect(readTicketGoal("issues/10-bad.md", project)).toEqual({
			error: 'Ticket issues/10-bad.md: Criterion "x check: `  `": empty command in check: `<cmd>`.',
		});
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

describe("workstreams", () => {
	it("refuses a --workstream name longer than the store takes", () => {
		expect(parseGoalCommand(`--workstream ${"w".repeat(LIMITS.name + 1)} x`)).toMatchObject({ kind: "error" });
		expect(parseGoalCommand(`--workstream ${"w".repeat(LIMITS.name)} x`)).toMatchObject({ kind: "set" });
	});

	it("parses --workstream as one token, with the other leading flags", () => {
		expect(parseGoalCommand("--workstream api --max 2 finish it")).toMatchObject({
			kind: "set",
			title: "finish it",
			maxTurns: 2,
			workstream: "api",
		});
		expect(parseGoalCommand("--workstream=team/api --ticket a.md")).toEqual({
			kind: "ticket",
			path: "a.md",
			maxTurns: undefined,
			workstream: "team/api",
		});
		expect(parseGoalCommand("--workstream")).toMatchObject({
			kind: "error",
			message: expect.stringContaining("Missing workstream name"),
		});
		expect(parseGoalCommand("--workstream --max 2 x")).toMatchObject({ kind: "error" });
		expect(parseGoalCommand("--workstream a --workstream b x")).toMatchObject({
			kind: "error",
			message: expect.stringContaining("--workstream is given twice"),
		});
	});

	it("parses resume with the rest of the line, and refuses a bare resume", () => {
		expect(parseGoalCommand("resume goal-verification-loop/03")).toEqual({
			kind: "resume",
			workstream: "goal-verification-loop/03",
		});
		expect(parseGoalCommand("RESUME  my work ")).toEqual({ kind: "resume", workstream: "my work" });
		expect(parseGoalCommand("resume")).toMatchObject({
			kind: "error",
			message: expect.stringContaining("Missing workstream"),
		});
		expect(parseGoalCommand("resumes the work")).toMatchObject({ kind: "set", title: "resumes the work" });
	});

	it("names the default workstream after the project and the ticket, else the title", () => {
		const cwd = "/home/u/My Repo";
		expect(
			defaultWorkstream(cwd, "Goal store", "goal-x", ".scratch/goal-verification-loop/issues/03-goal-store.md"),
		).toBe("my-repo/goal-verification-loop/03");
		expect(defaultWorkstream(cwd, "Ship X", "goal-x", "/abs/.scratch/feat/issues/12-a.md")).toBe("my-repo/feat/12");
		expect(defaultWorkstream(cwd, "Ship X!", "goal-x", "notes/01-x.md")).toBe("my-repo/ship-x");
		expect(defaultWorkstream(cwd, "修正 登入 bug", "goal-x")).toBe("my-repo/修正-登入-bug");
		expect(defaultWorkstream(cwd, "!!!", "goal-x")).toBe("my-repo/goal-x");
		expect(defaultWorkstream("/", "Ship X", "goal-x")).toBe("ship-x");
		const long = defaultWorkstream(cwd, "x", "goal-x", `.scratch/f/issues/${"1".repeat(300)}-a.md`);
		expect(long.length).toBe(LIMITS.name);
		expect(slugify(`${"a".repeat(59)} b c`)).toBe("a".repeat(59));
		expect(Array.from(slugify("é".repeat(80)))).toHaveLength(60);
	});

	it("shows the workstream in the status", () => {
		const base = { text: "finish", maxTurns: 3, continuations: 1, workstream: "api" };
		expect(describeGoal({ ...base, status: "active" })).toBe(
			"Goal (1/3 continuations, no cost limit, workstream api): finish",
		);
		expect(describeGoal({ ...base, status: "blocked", blockedReason: "why" })).toContain(
			"Goal blocked (1/3 continuations, no cost limit, workstream api), it needs the user: why",
		);
	});
});

describe("the store limits", () => {
	it("refuses more criteria, or longer ones, than the goal store takes", () => {
		const many = Array.from({ length: LIMITS.criteria + 1 }, (_, i) => `c ${i}`).join(" | ");
		expect(parseGoalCommand(`title | ${many}`)).toMatchObject({
			kind: "error",
			message: expect.stringContaining(`at most ${LIMITS.criteria} criteria`),
		});
		expect(parseGoalCommand(`title | ${"x".repeat(LIMITS.criterion + 1)}`)).toMatchObject({
			kind: "error",
			message: expect.stringContaining("Criterion c1 is too long"),
		});
		expect(parseGoalCommand(`title | run it check: \`${"y".repeat(LIMITS.criterion + 1)}\``)).toMatchObject({
			kind: "error",
		});
		const dir = mkdtempSync(join(process.env.HOME!, "ticket-"));
		const lines = Array.from({ length: LIMITS.criteria + 1 }, (_, i) => `- [ ] item ${i}`).join("\n");
		writeFileSync(join(dir, "t.md"), `# 01: T\n${lines}\n`);
		expect(readTicketGoal("t.md", dir)).toEqual({
			error: `Ticket t.md: A goal has at most ${LIMITS.criteria} criteria.`,
		});
	});

	it("gives the store a goal at the exact limits that it accepts", async () => {
		const parts = Array.from({ length: LIMITS.criteria }, (_, i) =>
			i === 0
				? `run check: \`${"y".repeat(LIMITS.criterion)}\``
				: `${i}${"x".repeat(LIMITS.criterion - String(i).length)}`,
		);
		const name = "w".repeat(LIMITS.name);
		const parsed = parseGoalCommand(`--max ${LIMITS.maxTurns} --workstream ${name} title | ${parts.join(" | ")}`);
		if (parsed.kind !== "set") throw new Error(`not parsed: ${JSON.stringify(parsed).slice(0, 200)}`);
		const desk = await openDesk({ path: join(mkdtempSync(join(process.env.HOME!, "desk-")), "desk.db") });
		try {
			const goal = desk.createGoal({
				workstream: parsed.workstream ?? "",
				title: parsed.title,
				criteria: parsed.criteria,
				ownerSession: "s",
				maxTurns: parsed.maxTurns ?? 1,
			});
			expect(goal.criteria).toHaveLength(LIMITS.criteria);
			expect(goal.maxTurns).toBe(LIMITS.maxTurns);
		} finally {
			desk.close();
		}
	});
});
