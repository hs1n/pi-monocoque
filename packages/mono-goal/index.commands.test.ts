import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SETTLE_DELAY_MS, turnScheduler } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandExec } from "./commands.js";

// The command runner is a fake here: no test in this file runs a real shell.
const exec = vi.hoisted(() => ({
	fn: undefined as undefined | ((...args: any[]) => Promise<{ exitCode: number | null }>),
	options: [] as unknown[],
}));
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-coding-agent")>();
	return {
		...actual,
		createLocalBashOperations: (options?: unknown) => {
			exec.options.push(options);
			return {
				exec: (...args: unknown[]) => {
					if (!exec.fn) throw new Error("no fake runner set");
					return exec.fn(...args);
				},
			};
		},
	};
});

import goalExtension, { ACCEPT_COMMANDS, GOAL_COMMAND, JUDGE_TIMEOUT_MS } from "./index.js";

const realSetTimeout = globalThis.setTimeout;
/** Let the turn scheduler send a waiting turn, as it does soon after a settled run. */
async function flushTurns(pi: unknown, ctx: unknown): Promise<void> {
	const scheduler = turnScheduler(pi as never, ctx as never);
	if (scheduler.pending().length === 0) return;
	if (globalThis.setTimeout !== realSetTimeout) await vi.advanceTimersByTimeAsync(SETTLE_DELAY_MS);
	else await new Promise((resolve) => realSetTimeout(resolve, SETTLE_DELAY_MS + 20));
}
const model = { provider: "test", id: "m" } as never;
const judgeModel = { provider: "judge", id: "j" } as never;
const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");
/** The /desk command as mono-desk registers it. */
const DESK_COMMAND = { name: "desk", source: "extension", sourceInfo: {} } as never;
const GUARD_CONFIG_PATH = join(process.env.HOME!, ".config", "mono-bash-guard", "config.json");
const project = mkdtempSync(join(process.env.HOME!, "goal-project-"));
const otherProject = mkdtempSync(join(process.env.HOME!, "goal-other-"));

function writeGuardConfig(config: Record<string, unknown>): void {
	mkdirSync(dirname(GUARD_CONFIG_PATH), { recursive: true });
	writeFileSync(GUARD_CONFIG_PATH, JSON.stringify(config), "utf-8");
}

function writeConfig(config: Record<string, unknown>): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify(config), "utf-8");
}

let entryCount = 0;
function assistantEntry(text: string) {
	entryCount += 1;
	return {
		type: "message",
		id: `e${entryCount}`,
		message: { role: "assistant", content: text ? [{ type: "text", text }] : [], timestamp: Date.now() },
	};
}

/** The fake runner: each command gives the next result in its list, the last one again after that. */
function runner(results: Record<string, Array<{ exitCode?: number; output?: string; error?: string }>>) {
	const fn = vi.fn<CommandExec>(async (command, _cwd, options) => {
		const list = results[command] ?? [{}];
		const result = list.length > 1 ? list.shift()! : list[0]!;
		if (result.output) options.onData(Buffer.from(result.output));
		if (result.error) throw new Error(result.error);
		return { exitCode: result.exitCode ?? 0 };
	});
	exec.fn = fn as never;
	return fn;
}

type Sent = { content: string; details: { verdicts: Array<Record<string, unknown>> } };

function setup(options: { accept?: boolean; hasUI?: boolean; sessionId?: string; judge?: string; cwd?: string } = {}) {
	const { pi, captured } = createMockPi({ getCommands: vi.fn(() => [DESK_COMMAND]) });
	goalExtension(pi);
	const completeSimple = vi.fn(async () => ({
		role: "assistant",
		content: [
			{ type: "text", text: options.judge ?? '{"verdicts":[{"id":"c2","verdict":"pass","reason":"docs seen"}]}' },
		],
		stopReason: "stop",
	}));
	const branch: unknown[] = [assistantEntry("before the goal")];
	const hasUI = options.hasUI ?? true;
	const ctx = createMockCtx({
		hasUI,
		mode: hasUI ? "tui" : undefined,
		model,
		models: [model, judgeModel],
		sessionId: options.sessionId ?? "sess1",
		branch: branch as never,
		cwd: options.cwd ?? project,
	}) as never as {
		ui: {
			notify: ReturnType<typeof vi.fn>;
			select: ReturnType<typeof vi.fn>;
			onTerminalInput: ReturnType<typeof vi.fn>;
			setStatus: ReturnType<typeof vi.fn>;
		};
		model: unknown;
		modelRegistry: object;
	};
	ctx.ui.select.mockImplementation(async () => (options.accept === false ? undefined : ACCEPT_COMMANDS));
	Object.defineProperty(ctx.modelRegistry, "runtime", { value: { completeSimple }, configurable: true });
	const runCommand = async (args: string) => {
		await captured.commands.get(GOAL_COMMAND)!.handler(args, ctx as never);
	};
	const settle = async (text: string | Record<string, unknown> = "Done") => {
		for (const handler of captured.events.get("before_agent_start") ?? []) {
			await handler({ type: "before_agent_start", messageType: "user", prompt: "go" }, ctx as never);
		}
		branch.push(typeof text === "string" ? assistantEntry(text) : text);
		for (const handler of captured.events.get("agent_settled") ?? []) {
			await handler({ type: "agent_settled", aborted: false }, ctx as never);
		}
		await flushTurns(pi, ctx);
	};
	const lifecycle = async (name: "session_start" | "session_shutdown") => {
		for (const handler of captured.events.get(name) ?? []) {
			await handler({ type: name, reason: name === "session_start" ? "reload" : "quit" }, ctx as never);
		}
	};
	const notices = () => ctx.ui.notify.mock.calls.map((call: unknown[]) => call[0] as string);
	const sent = () => vi.mocked(pi.sendMessage).mock.calls.map((call) => (call as unknown as [Sent])[0]);
	return { pi, captured, ctx, completeSimple, runCommand, settle, lifecycle, notices, sent };
}

const store = async () => (await import("./store.js")).goalStore();

/** The decision id that the blocked goal of session `sess1` holds, read from its store row. */
async function heldDecisionId(): Promise<number | undefined> {
	const desk = await (await import("./store.js")).goalStore();
	return desk.listGoalsByOwner("sess1", ["blocked"])[0]?.decisionId;
}

/**
 * Match the stable parts of a stop notice: the stop (the first limit, then the
 * others in brackets), the open criteria, and the decision that the stored goal holds.
 */
async function expectStopNotice(notice: string | undefined, stop: string, open?: string) {
	const prefix = `Goal blocked, it needs the user: ${stop}.`;
	expect(notice).toMatch(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
	if (open !== undefined) expect(notice).toContain(`. Open: ${open}.`);
	const id = await heldDecisionId();
	expect(id).toBeTypeOf("number");
	expect(notice).toContain(`Waiting on desk decision #${id}; answer it with /desk.`);
}

beforeEach(() => {
	rmSync(CONFIG_PATH, { force: true });
	writeConfig({ judgeModel: "judge/j" });
	exec.fn = undefined;
	exec.options = [];
});

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
	rmSync(GUARD_CONFIG_PATH, { force: true });
	vi.useRealTimers();
});

describe("mono-goal command criteria", () => {
	it("asks once for every command, runs it in the project with the timeout, and passes on exit 0", async () => {
		const fn = runner({ "npm test": [{ exitCode: 0 }] });
		const { ctx, runCommand, settle, notices, completeSimple } = setup();
		await runCommand("ship | tests pass check: `npm test` | lint clean check: `npm run lint`");
		expect(ctx.ui.select).toHaveBeenCalledTimes(1);
		const [title, choices, opts] = ctx.ui.select.mock.calls[0] as [string, string[], { blockedKind: string }];
		expect(title).toContain("- c1: npm test\n- c2: npm run lint");
		expect(choices).toEqual([ACCEPT_COMMANDS, "Do not run them"]);
		expect(opts.blockedKind).toBe("permission");
		const desk = await store();
		expect(desk.listGoalsByOwner("sess1", ["active"])[0]?.acceptedCommands).toEqual({
			cwd: realpathSync(project),
			commands: { c1: "npm test", c2: "npm run lint" },
		});

		await settle();
		expect(fn.mock.calls.map((call) => [call[0], call[1], call[2].timeout])).toEqual([
			["npm test", project, 120],
			["npm run lint", project, 120],
		]);
		expect(completeSimple).not.toHaveBeenCalled();
		expect(notices().at(-1)).toBe("Goal achieved: ship");
	});

	it("continues on a failed command with its exit code and output tail", async () => {
		runner({ "npm test": [{ exitCode: 1, output: "FAIL src/a.test.ts\n1 failed\n" }] });
		const { runCommand, settle, notices, sent } = setup();
		await runCommand("ship | tests pass check: `npm test`");
		await settle();
		expect(notices().at(-1)).toBe("Goal not met (1/3): c1 (fail): exit 1");
		const message = sent()[0]!;
		expect(message.content).toContain(
			"- c1 (fail): tests pass\n  Command: npm test\n  Reason: exit 1\n  Output (end):\n```\nFAIL src/a.test.ts\n1 failed\n```",
		);
		expect(message.content).toContain("runs each command criterion again itself");
		expect(message.content).not.toContain("Show tool evidence again");
		expect(message.details.verdicts[0]).toMatchObject({
			id: "c1",
			exitCode: 1,
			outputTail: "FAIL src/a.test.ts\n1 failed",
		});
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(desk.lastVerdicts(row!.id).map((v) => [v.criterionId, v.verdict, v.reason])).toEqual([
			["c1", "fail", "exit 1"],
		]);
	});

	it("gives fail on a timeout, from commandTimeoutSec", async () => {
		writeConfig({ judgeModel: "judge/j", commandTimeoutSec: 7 });
		const fn = runner({ "npm test": [{ error: "timeout:7" }] });
		const { runCommand, settle, notices } = setup();
		await runCommand("ship | tests pass check: `npm test`");
		await settle();
		expect(fn.mock.calls[0]?.[2].timeout).toBe(7);
		expect(notices().at(-1)).toBe("Goal not met (1/3): c1 (fail): timed out after 7s");
	});

	it("blocks a command the guard blocks, without running it", async () => {
		const fn = runner({});
		const { runCommand, settle, notices, sent } = setup();
		await runCommand("ship | clean check: `sudo rm -rf /`");
		await settle();
		expect(fn).not.toHaveBeenCalled();
		expect(sent()).toEqual([]);
		expect(notices().at(-1)).toMatch(/^Goal blocked, it needs the user: c1 \(unknown\): blocked by guard: /);
	});

	it("does not run a command the user declined, or with no interactive UI", async () => {
		for (const options of [{ accept: false }, { hasUI: false }]) {
			const fn = runner({});
			const { ctx, runCommand, settle, notices, sent } = setup(options);
			await runCommand(`--workstream w${options.hasUI === false ? 2 : 1} ship | tests pass check: \`npm test\``);
			expect(ctx.ui.select).toHaveBeenCalledTimes(options.hasUI === false ? 0 : 1);
			expect(notices().some((n) => n.startsWith("Goal commands"))).toBe(true);
			await settle();
			expect(fn).not.toHaveBeenCalled();
			expect(sent()).toEqual([]);
			expect(notices().at(-1)).toBe(
				"Goal blocked, it needs the user: c1 (unknown): the user has not accepted this command",
			);
		}
	});

	describe("a resume whose goal changes during the acceptance dialog", () => {
		/** A blocked goal of sess1 on workstream api, with a command that sess1 did not accept. */
		const blockedGoal = async () => {
			runner({});
			const owner = setup({ accept: false });
			await owner.runCommand("--workstream api ship | tests pass check: `npm test`");
			await owner.settle();
			const desk = await store();
			const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
			return { desk, id: row!.id };
		};

		it("fails when another session took the goal, and leaves the goal to that session", async () => {
			const { desk, id } = await blockedGoal();
			const other = setup({ sessionId: "sess2" });
			other.ctx.ui.select.mockImplementationOnce(async () => {
				desk.claimGoal("api", "sess3");
				return ACCEPT_COMMANDS;
			});
			await other.runCommand("resume api");
			expect(other.notices().at(-1)).toBe(
				"Goal resume failed: another session took workstream api during the dialog",
			);
			expect(desk.getGoal(id)).toMatchObject({ ownerSession: "sess3", status: "blocked" });
			expect(desk.getGoal(id).acceptedCommands?.commands.c1).toBeUndefined();
			// The failed resume set no goal in this session.
			await other.runCommand("");
			expect(other.notices().at(-1)).toMatch(/^No active goal\./);
		});

		it("fails when the goal ended, and does not make it active again", async () => {
			const { desk, id } = await blockedGoal();
			const other = setup({ sessionId: "sess2" });
			other.ctx.ui.select.mockImplementationOnce(async () => {
				desk.saveCheck(id, "sess2", [], { status: "cleared" });
				return ACCEPT_COMMANDS;
			});
			await other.runCommand("resume api");
			expect(other.notices().at(-1)).toBe("Goal resume failed: the goal of workstream api ended during the dialog");
			expect(desk.getGoal(id).status).toBe("cleared");
			await other.runCommand("");
			expect(other.notices().at(-1)).toMatch(/^No active goal\./);
		});

		it("drops the resume when the session resets during the dialog, and saves no acceptance", async () => {
			const { id } = await blockedGoal();
			const other = setup({ sessionId: "sess2" });
			let answer: (value: string) => void = () => {};
			other.ctx.ui.select.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
			const resuming = other.runCommand("resume api");
			await vi.waitFor(() => expect(other.ctx.ui.select).toHaveBeenCalled());
			const before = other.notices().length;
			await other.lifecycle("session_shutdown");
			answer(ACCEPT_COMMANDS);
			await resuming;
			expect(other.notices().slice(before)).toEqual([]);
			const desk = await store();
			expect(desk.getGoal(id)).toMatchObject({ status: "blocked" });
			expect(desk.getGoal(id).acceptedCommands?.commands.c1).toBeUndefined();
			await other.runCommand("");
			expect(other.notices().at(-1)).toMatch(/^No active goal\./);
		});
	});

	it("sets no goal when the session resets while the acceptance dialog is open", async () => {
		runner({});
		const { ctx, runCommand, lifecycle, notices } = setup();
		let answer: (value: string) => void = () => {};
		ctx.ui.select.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		const setting = runCommand("--workstream reset-api ship | tests pass check: `npm test`");
		await vi.waitFor(() => expect(ctx.ui.select).toHaveBeenCalled());
		const before = notices().length;
		await lifecycle("session_shutdown");
		answer(ACCEPT_COMMANDS);
		await setting;
		expect(notices().slice(before)).toEqual([]);
		const desk = await store();
		expect(desk.listGoalsByOwner("sess1", ["active", "blocked"]).map((g) => g.workstream)).not.toContain("reset-api");
		await runCommand("");
		expect(notices().at(-1)).toMatch(/^No active goal\./);
	});

	it("asks again for a changed command at resume, and a newly accepted command makes a blocked goal active", async () => {
		const fn = runner({ "npm test": [{ exitCode: 1 }] });
		const owner = setup({ accept: false });
		await owner.runCommand("--workstream api ship | tests pass check: `npm test`");
		await owner.settle();
		expect(owner.notices().at(-1)).toContain("Goal blocked");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
		// An old acceptance of another text does not cover this command.
		desk.updateGoal(row!.id, {
			acceptedCommands: { cwd: realpathSync(project), commands: { c1: "npm test --old" } },
		});

		const other = setup({ sessionId: "sess2" });
		await other.runCommand("resume api");
		expect(other.ctx.ui.select).toHaveBeenCalledTimes(1);
		expect(desk.getGoal(row!.id)).toMatchObject({
			status: "active",
			acceptedCommands: { cwd: realpathSync(project), commands: { c1: "npm test" } },
		});
		expect(desk.getGoal(row!.id).blockedReason).toBeUndefined();
		expect(desk.getWorkstream("api").status).toBe("active");
		await other.settle();
		expect(fn).toHaveBeenCalledTimes(1);
		expect(other.notices().at(-1)).toBe("Goal not met (1/3): c1 (fail): exit 1");

		// Accepted already: a resume does not ask again.
		const third = setup({ sessionId: "sess3" });
		await third.runCommand("resume api");
		expect(third.ctx.ui.select).not.toHaveBeenCalled();
	});

	it("asks again when a goal is resumed in another folder, and runs only what was accepted there", async () => {
		const fn = runner({ "npm test": [{ exitCode: 1 }] });
		const owner = setup();
		await owner.runCommand("--workstream api ship | tests pass check: `npm test`");
		expect(owner.ctx.ui.select).toHaveBeenCalledTimes(1);
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);

		// Without an interactive UI the other folder accepts nothing: the command does not run.
		const headless = setup({ sessionId: "sess2", cwd: otherProject, hasUI: false });
		await headless.runCommand("resume api");
		await headless.settle();
		expect(fn).not.toHaveBeenCalled();
		expect(headless.notices().at(-1)).toBe(
			"Goal blocked, it needs the user: c1 (unknown): the user has not accepted this command",
		);

		const other = setup({ sessionId: "sess3", cwd: otherProject });
		await other.runCommand("resume api");
		expect(other.ctx.ui.select).toHaveBeenCalledTimes(1);
		expect((other.ctx.ui.select.mock.calls[0] as [string])[0]).toContain(`in ${otherProject} after`);
		expect(desk.getGoal(row!.id)).toMatchObject({
			status: "active",
			acceptedCommands: { cwd: realpathSync(otherProject), commands: { c1: "npm test" } },
		});
		await other.settle();
		expect(fn.mock.calls.map((call) => call[1])).toEqual([otherProject]);
	});

	it("treats a stored acceptance of the old shape as not accepted", async () => {
		const fn = runner({ "npm test": [{ exitCode: 0 }] });
		const owner = setup();
		await owner.runCommand("--workstream api ship | tests pass check: `npm test`");
		const desk = await store();
		const { DatabaseSync } = await import("node:sqlite");
		const raw = new DatabaseSync(desk.path);
		raw.exec(`UPDATE goals SET accepted_commands = '{"c1":"npm test"}'`);
		raw.close();
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("resume api");
		expect(other.ctx.ui.select).toHaveBeenCalledTimes(1);
		await other.settle();
		expect(fn).toHaveBeenCalledTimes(1);
		expect(other.notices().at(-1)).toBe("Goal achieved: ship");
	});

	it("runs commands with Pi's shell path and command prefix", async () => {
		const fn = runner({ "shopt -s expand_aliases\nnpm test": [{ exitCode: 0 }] });
		const { pi, runCommand, settle, notices } = setup();
		(pi as unknown as { getSettings: () => unknown }).getSettings = () => ({
			shellPath: "~/bin/bash",
			shellCommandPrefix: "shopt -s expand_aliases",
		});
		await runCommand("ship | tests pass check: `npm test`");
		await settle();
		expect(fn.mock.calls.map((call) => call[0])).toEqual(["shopt -s expand_aliases\nnpm test"]);
		expect(exec.options).toEqual([{ shellPath: join(process.env.HOME!, "bin", "bash") }]);
		expect(notices().at(-1)).toBe("Goal achieved: ship");
	});

	it("shows a status line while a command runs, and clears it before the judge and on every stop", async () => {
		let status: unknown[] = [];
		exec.fn = async () => {
			status = [...setupCtx!.ui.setStatus.mock.calls.at(-1)!];
			return { exitCode: 0 };
		};
		let setupCtx: ReturnType<typeof setup>["ctx"] | undefined;
		const passing = setup();
		setupCtx = passing.ctx;
		let atJudge: unknown[] | undefined;
		passing.completeSimple.mockImplementationOnce(async () => {
			atJudge = passing.ctx.ui.setStatus.mock.calls.at(-1);
			return {
				role: "assistant",
				content: [{ type: "text", text: '{"verdicts":[{"id":"c2","verdict":"pass","reason":"docs seen"}]}' }],
				stopReason: "stop",
			};
		});
		await passing.runCommand("ship | tests pass check: `npm test` | docs written");
		await passing.settle();
		expect(status).toEqual(["mono-goal", "goal: c1 npm test — Esc cancels"]);
		expect(atJudge).toEqual(["mono-goal", undefined]);
		expect(passing.ctx.ui.setStatus.mock.calls.at(-1)).toEqual(["mono-goal", undefined]);

		// A runner error and an Escape clear it too.
		for (const stop of ["error", "escape"] as const) {
			exec.fn =
				stop === "error"
					? async () => {
							throw new Error("spawn failed");
						}
					: (_command: string, _cwd: string, options: { signal: AbortSignal }) =>
							new Promise((_resolve, reject) =>
								options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
							);
			const one = setup({ sessionId: `sess-${stop}` });
			await one.runCommand(`--workstream ${stop} ship | tests pass check: \`npm test\``);
			const settled = one.settle();
			if (stop === "escape") {
				await vi.waitFor(() => expect(one.ctx.ui.onTerminalInput).toHaveBeenCalled());
				(one.ctx.ui.onTerminalInput.mock.calls[0]![0] as (data: string) => unknown)("\u001b");
			}
			await settled;
			expect(one.ctx.ui.setStatus).toHaveBeenCalledWith("mono-goal", "goal: c1 npm test — Esc cancels");
			expect(one.ctx.ui.setStatus.mock.calls.at(-1)).toEqual(["mono-goal", undefined]);
		}

		// No interactive UI: no status line.
		runner({ "npm test": [{ exitCode: 0 }] });
		const headless = setup({ sessionId: "sess-headless", hasUI: false });
		await headless.runCommand("--workstream headless ship | tests pass check: `npm test`");
		await headless.settle();
		expect(headless.ctx.ui.setStatus).not.toHaveBeenCalled();
	});

	it("names a command regression when the judge call fails", async () => {
		runner({ "npm test": [{ exitCode: 0 }, { exitCode: 1 }] });
		const { runCommand, settle, notices, completeSimple } = setup({
			judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}',
		});
		await runCommand("ship | tests pass check: `npm test` | docs written");
		await settle();
		completeSimple.mockImplementation(async () => ({
			role: "assistant",
			content: [],
			stopReason: "error",
			errorMessage: "provider down",
		}));
		await settle();
		// The next check compares with the stored fail, so the regression stops the loop here.
		await expectStopNotice(notices().at(-1), "regression: c1 passed before and now fails");
		expect(notices().at(-1)).toMatch(/\. Open: judge call failed: .+; c1 \(regression\): exit 1\. /);
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
		expect(row).toBeDefined();
		// The decision names the judgment criterion too, from its last verdict.
		const context = desk.getDecision(row!.decisionId ?? 0).context ?? "";
		expect(context).toContain("- c1 (regression): exit 1");
		expect(context).toContain("- c2 (fail): no docs");
	});

	it("only names a command regression on a judge failure when stopOnRegression is false", async () => {
		writeConfig({ judgeModel: "judge/j", stopOnRegression: false });
		runner({ "npm test": [{ exitCode: 0 }, { exitCode: 1 }] });
		const { runCommand, settle, notices, completeSimple } = setup({
			judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}',
		});
		await runCommand("ship | tests pass check: `npm test` | docs written");
		await settle();
		completeSimple.mockImplementation(async () => ({
			role: "assistant",
			content: [],
			stopReason: "error",
			errorMessage: "provider down",
		}));
		await settle();
		expect(notices().at(-1)).toMatch(/^Goal check failed: .+\. Commands: c1 \(regression\): exit 1$/);
	});

	it("keeps a stored pass through a guard block, so a later fail is a regression", async () => {
		runner({ "git push origin feature": [{ exitCode: 0 }, { exitCode: 1 }] });
		const owner = setup({ judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}' });
		await owner.runCommand("--workstream api ship | pushed check: `git push origin feature` | docs written");
		await owner.settle();
		expect(owner.notices().at(-1)).toBe("Goal not met (1/3): c2 (fail): no docs");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);

		writeGuardConfig({ allowBranchPush: false });
		await owner.settle();
		expect(owner.notices().at(-1)).toMatch(
			/^Goal not met \(2\/3\): c1 \(unknown\): blocked by guard: .*; c2 \(fail\)/,
		);
		expect(desk.lastVerdicts(row!.id).find((v) => v.criterionId === "c1")?.verdict).toBe("pass");

		writeGuardConfig({ allowBranchPush: true });
		await owner.settle();
		// Three limits hold at once: the regression names the stop, the others follow.
		await expectStopNotice(
			owner.notices().at(-1),
			"regression: c1 passed before and now fails (also: attempts, no progress)",
			"c1 (regression): exit 1; c2 (fail): no docs",
		);
	});

	it("starts no progress from a new base after a block for the user", async () => {
		writeConfig({ judgeModel: "judge/j", stopOnRegression: false });
		runner({
			"git push origin feature": [{ exitCode: 0 }, { exitCode: 0 }, { exitCode: 1 }],
			"npm test": [{ exitCode: 1 }, { exitCode: 1 }, { exitCode: 0 }],
		});
		const owner = setup();
		await owner.runCommand(
			"--workstream api --max-attempts 10 ship | pushed check: `git push origin feature` | tests check: `npm test`",
		);
		await owner.settle();
		await owner.settle();
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(desk.getGoal(row!.id)).toMatchObject({ staleRuns: 1, lastFailed: ["c2"] });

		writeGuardConfig({ allowBranchPush: false });
		await owner.settle();
		expect(owner.notices().at(-1)).toMatch(/^Goal blocked, it needs the user: c1 \(unknown\): blocked by guard/);
		expect(desk.getGoal(row!.id).staleRuns).toBe(0);
		expect(desk.getGoal(row!.id).lastFailed).toBeUndefined();

		writeGuardConfig({ allowBranchPush: true });
		await owner.runCommand("resume api");
		await owner.settle();
		expect(owner.notices().at(-1)).toBe("Goal not met (3/3): c1 (regression): exit 1");
	});

	it("sets a blocked goal active at resume; the next check blocks it again when the cause remains", async () => {
		rmSync(CONFIG_PATH, { force: true });
		runner({});
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		await owner.settle();
		expect(owner.notices().at(-1)).toMatch(/^Goal blocked, it needs the user: c1 \(unknown\): the judge model/);
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);

		const other = setup({ sessionId: "sess2" });
		await other.runCommand("resume api");
		expect(other.ctx.ui.select).not.toHaveBeenCalled();
		expect(desk.getGoal(row!.id)).toMatchObject({ status: "active", ownerSession: "sess2" });
		expect(desk.getGoal(row!.id).blockedReason).toBeUndefined();
		expect(desk.getWorkstream("api").status).toBe("active");
		expect(other.notices().at(-1)).toBe(
			"Goal resumed: Goal (0/3 continuations, cost $0.00/$1.00, workstream api): finish",
		);

		await other.settle();
		expect(other.notices().at(-1)).toMatch(/^Goal blocked, it needs the user: c1 \(unknown\): the judge model/);
		expect(desk.getGoal(row!.id).status).toBe("blocked");
	});

	it("stops on Escape with no verdict, no continuation and a notice", async () => {
		exec.fn = (_command: string, _cwd: string, options: { signal: AbortSignal }) =>
			new Promise((_resolve, reject) =>
				options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
			);
		const { ctx, runCommand, settle, notices, sent } = setup();
		await runCommand("ship | tests pass check: `npm test`");
		const settled = settle();
		await vi.waitFor(() => expect(ctx.ui.onTerminalInput).toHaveBeenCalled());
		const handler = ctx.ui.onTerminalInput.mock.calls[0]![0] as (data: string) => unknown;
		expect(handler("a")).toBeUndefined();
		expect(handler("\u001b")).toEqual({ consume: true });
		await settled;
		expect(notices().at(-1)).toBe("Goal check cancelled");
		expect(sent()).toEqual([]);
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(row?.continuations).toBe(0);
		expect(desk.lastVerdicts(row!.id)).toEqual([]);
	});

	it("reports a command that passed and now fails as a regression, also after a reload", async () => {
		runner({ "npm test": [{ exitCode: 0 }, { exitCode: 1 }] });
		const { runCommand, settle, notices, lifecycle } = setup({
			judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}',
		});
		await runCommand("ship | tests pass check: `npm test` | docs written");
		await settle();
		expect(notices().at(-1)).toBe("Goal not met (1/3): c2 (fail): no docs");
		await lifecycle("session_shutdown");
		await lifecycle("session_start");
		await settle();
		await expectStopNotice(
			notices().at(-1),
			"regression: c1 passed before and now fails",
			"c1 (regression): exit 1; c2 (fail): no docs",
		);
	});

	it("does not show command verdicts to the judge", async () => {
		runner({ "npm test": [{ exitCode: 1 }] });
		const { runCommand, settle, completeSimple } = setup({
			judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}',
		});
		await runCommand("ship | tests pass check: `npm test` | docs written");
		await settle();
		await settle();
		const input = (completeSimple.mock.calls[1] as unknown as [unknown, { messages: Array<{ content: string }> }])[1]
			.messages[0]!.content;
		expect(input).toContain('<verdict id="c2" value="fail">no docs</verdict>');
		expect(input).not.toContain('id="c1"');
	});

	it("runs the commands when the run has no assistant text or no session model, and skips only the judge", async () => {
		const fn = runner({ "npm test": [{ exitCode: 1, output: "1 failed" }] });
		const mixed = setup();
		await mixed.runCommand("ship | tests pass check: `npm test` | docs written");
		await mixed.settle("");
		expect(fn).toHaveBeenCalledTimes(1);
		expect(mixed.completeSimple).not.toHaveBeenCalled();
		expect(mixed.notices().at(-1)).toBe("Goal not met (1/3): c1 (fail): exit 1");
		expect(mixed.sent()[0]?.content).not.toContain("c2");

		runner({ "npm test": [{ exitCode: 0 }] });
		const passing = setup({ sessionId: "sess2" });
		await passing.runCommand("--workstream other ship | tests pass check: `npm test` | docs written");
		passing.ctx.model = undefined;
		await passing.settle();
		expect(passing.completeSimple).not.toHaveBeenCalled();
		expect(passing.sent()).toEqual([]);
		expect(passing.notices().at(-1)).toBe("Goal check skipped: no session model is selected.");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess2", ["active"]);
		expect(desk.lastVerdicts(row!.id).map((v) => [v.criterionId, v.verdict])).toEqual([["c1", "pass"]]);

		runner({ "npm test": [{ exitCode: 0 }] });
		const commandsOnly = setup({ sessionId: "sess3" });
		await commandsOnly.runCommand("--workstream third ship | tests pass check: `npm test`");
		commandsOnly.ctx.model = undefined;
		await commandsOnly.settle("");
		expect(commandsOnly.notices().at(-1)).toBe("Goal achieved: ship");
	});

	it("gives a slow command its own time limit, not the judge timer", async () => {
		vi.useFakeTimers();
		exec.fn = () => new Promise((resolve) => setTimeout(() => resolve({ exitCode: 0 }), JUDGE_TIMEOUT_MS + 30_000));
		const { runCommand, settle, notices, completeSimple } = setup();
		await runCommand("ship | tests pass check: `npm test` | docs written");
		const settled = settle();
		await vi.advanceTimersByTimeAsync(JUDGE_TIMEOUT_MS + 30_000);
		await settled;
		expect(completeSimple).toHaveBeenCalledTimes(1);
		expect(notices().at(-1)).toBe("Goal achieved: ship");
	});

	it("does not block a new goal when a run settles while the dialog is open", async () => {
		const fn = runner({ "npm test": [{ exitCode: 0 }] });
		const { ctx, runCommand, settle, notices } = setup();
		let answer: (value: string) => void = () => {};
		ctx.ui.select.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		const setting = runCommand("ship | tests pass check: `npm test`");
		await vi.waitFor(() => expect(ctx.ui.select).toHaveBeenCalled());
		await settle();
		expect(fn).not.toHaveBeenCalled();
		answer(ACCEPT_COMMANDS);
		await setting;
		await settle();
		expect(fn).toHaveBeenCalledTimes(1);
		expect(notices().at(-1)).toBe("Goal achieved: ship");
	});

	it("saves the command verdicts when the judge call fails, with no continuation", async () => {
		runner({ "npm test": [{ exitCode: 0 }] });
		const { runCommand, settle, notices, sent, completeSimple } = setup();
		completeSimple.mockImplementation(async () => ({
			role: "assistant",
			content: [],
			stopReason: "error",
			errorMessage: "provider down",
		}));
		await runCommand("ship | tests pass check: `npm test` | docs written");
		await settle();
		expect(notices().at(-1)).toMatch(/^Goal check failed: /);
		expect(sent()).toEqual([]);
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(desk.lastVerdicts(row!.id).map((v) => [v.criterionId, v.verdict])).toEqual([["c1", "pass"]]);
	});

	it("leaves the no-progress count as it is at a check where the judge was skipped", async () => {
		runner({ "npm test": [{ exitCode: 1 }] });
		const { runCommand, settle } = setup({ judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}' });
		await runCommand(
			"--workstream api --max 10 --max-attempts 10 --max-stale 10 ship | tests check: `npm test` | docs",
		);
		await settle();
		await settle();
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(desk.getGoal(row!.id)).toMatchObject({ staleRuns: 1, lastFailed: ["c1", "c2"] });
		// No text: the judge is skipped, the command still runs and fails.
		await settle("");
		expect(desk.getGoal(row!.id)).toMatchObject({ status: "active", staleRuns: 1, lastFailed: ["c1", "c2"] });
	});

	it("revives a goal after a defused continuation from the failed set of the latest check, also a judge-skipped one", async () => {
		writeConfig({ judgeModel: "judge/j", stopOnRegression: false });
		runner({ "npm test": [{ exitCode: 1 }, { exitCode: 0 }, { exitCode: 1 }] });
		const { runCommand, settle, sent, captured, notices } = setup({
			judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}',
		});
		await runCommand("--workstream api --max 10 --max-stale 10 ship | tests check: `npm test` | docs");
		await settle(); // c1 and c2 fail: a continuation names both
		await settle(); // c1 passes, c2 fails: a continuation names c2, which has used its 2 attempts
		await settle(""); // judge skipped, c1 fails: a continuation names c1
		const late = sent().at(-1);
		await settle(""); // judge skipped, c1 fails after 2 continuations: the attempts stop the goal
		expect(notices().at(-1)).toMatch(/^Goal blocked, it needs the user: attempt limit reached: c1 still fails/);
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
		// The last continuation never ran: its attempt on c1 comes back. c2 had no verdict at the latest
		// check, so its spent attempts do not keep the goal stopped.
		for (const handler of captured.events.get("before_agent_start") ?? []) {
			await handler({ type: "before_agent_start", messageType: "custom", message: late }, {} as never);
		}
		expect(desk.getGoal(row!.id)).toMatchObject({ status: "active", attempts: { c1: 1, c2: 2 } });
	});

	it("re-reads the goal after the resume dialog, and no decision poll acts while it is open", async () => {
		runner({ "npm test": [{ exitCode: 1 }] });
		const s = setup({ judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}' });
		const desk = await store();
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
		await s.runCommand(
			"--workstream api --max 1 --max-attempts 10 --max-stale 10 ship | tests check: `npm test` | docs",
		);
		await s.settle();
		await s.settle();
		const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
		const id = row!.decisionId ?? 0;
		expect(row).toMatchObject({ continuations: 1, staleRuns: 1 });
		const count = s.sent().length;
		// Accepted for another folder: the resume asks again.
		desk.updateGoal(
			row!.id,
			{ acceptedCommands: { cwd: realpathSync(otherProject), commands: { c1: "npm test" } } },
			"sess1",
		);
		let release: ((answer: string) => void) | undefined;
		s.ctx.ui.select.mockImplementationOnce(
			() =>
				new Promise<string>((resolve) => {
					release = resolve;
				}),
		);
		const resuming = s.runCommand("resume api");
		for (let i = 0; i < 50 && !release; i++) await new Promise((resolve) => setImmediate(resolve));
		expect(release).toBeDefined();
		// While the dialog is open: the user answers Continue, and the stored counters change.
		desk.answerDecision(id, "Continue with a new budget", "user");
		desk.saveCheck(row!.id, "sess1", [], { staleRuns: 5 });
		await vi.advanceTimersByTimeAsync(10_000 + 3_000 * 3);
		expect(desk.getGoal(row!.id)).toMatchObject({ status: "blocked", continuations: 1 });
		expect(s.sent()).toHaveLength(count);
		release?.(ACCEPT_COMMANDS);
		await resuming;
		const after = desk.getGoal(row!.id);
		// The resume is the user's act; the old answer is taken off the goal, not acted on.
		expect(after).toMatchObject({ status: "active", continuations: 1, staleRuns: 5 });
		expect(after.decisionId).toBeUndefined();
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
		expect(s.sent()).toHaveLength(count);
		// The goal in memory has the counters read after the dialog.
		await s.settle();
		expect(desk.getGoal(row!.id).staleRuns).toBe(6);
	});

	it("stops on the cost at a check where the judge was skipped, and the decision names every open criterion", async () => {
		runner({ "npm test": [{ exitCode: 0 }] });
		const { runCommand, settle, notices } = setup({
			judge: '{"verdicts":[{"id":"c2","verdict":"fail","reason":"no docs"}]}',
		});
		await runCommand("--workstream api --max-cost 0.1 ship | tests check: `npm test` | docs");
		await settle();
		// No text: the judge is skipped, the command passes, and only the cost can stop the goal.
		await settle({
			type: "message",
			id: "costly",
			timestamp: new Date(Date.now() + 60_000).toISOString(),
			message: {
				role: "assistant",
				content: [],
				usage: { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.2 } },
			},
		});
		await expectStopNotice(notices().at(-1), "cost limit reached: $0.20 of $0.10");
		expect(notices().at(-1)).not.toContain("Open:");
		// The cost stop says how to go on: a new budget, a goal set again with a higher limit, or the config.
		expect(notices().at(-1)).toContain(
			'To go on, answer the decision with "Continue with a new budget", or set the goal again with --max-cost <usd>. Raise maxCostUsd in the mono-goal config for later goals.',
		);
		const desk = await store();
		expect(desk.getDecision((await heldDecisionId()) ?? 0).context).toContain("- c2 (fail): no docs");
	});
});
