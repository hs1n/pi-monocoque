import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandExec } from "./commands.js";

// The command runner is a fake here: no test in this file runs a real shell.
const exec = vi.hoisted(() => ({
	fn: undefined as undefined | ((...args: any[]) => Promise<{ exitCode: number | null }>),
}));
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-coding-agent")>();
	return {
		...actual,
		createLocalBashOperations: () => ({
			exec: (...args: unknown[]) => {
				if (!exec.fn) throw new Error("no fake runner set");
				return exec.fn(...args);
			},
		}),
	};
});

import goalExtension, { ACCEPT_COMMANDS, GOAL_COMMAND, JUDGE_TIMEOUT_MS } from "./index.js";

const model = { provider: "test", id: "m" } as never;
const judgeModel = { provider: "judge", id: "j" } as never;
const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");
const project = mkdtempSync(join(process.env.HOME!, "goal-project-"));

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

function setup(options: { accept?: boolean; hasUI?: boolean; sessionId?: string; judge?: string } = {}) {
	const { pi, captured } = createMockPi();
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
		cwd: project,
	}) as never as {
		ui: {
			notify: ReturnType<typeof vi.fn>;
			select: ReturnType<typeof vi.fn>;
			onTerminalInput: ReturnType<typeof vi.fn>;
		};
		model: unknown;
		modelRegistry: object;
	};
	ctx.ui.select.mockImplementation(async () => (options.accept === false ? undefined : ACCEPT_COMMANDS));
	Object.defineProperty(ctx.modelRegistry, "runtime", { value: { completeSimple }, configurable: true });
	const runCommand = async (args: string) => {
		await captured.commands.get(GOAL_COMMAND)!.handler(args, ctx as never);
	};
	const settle = async (text = "Done") => {
		for (const handler of captured.events.get("before_agent_start") ?? []) {
			await handler({ type: "before_agent_start", messageType: "user", prompt: "go" }, ctx as never);
		}
		branch.push(assistantEntry(text));
		for (const handler of captured.events.get("agent_settled") ?? []) {
			await handler({ type: "agent_settled", aborted: false }, ctx as never);
		}
	};
	const lifecycle = async (name: "session_start" | "session_shutdown") => {
		for (const handler of captured.events.get(name) ?? []) {
			await handler({ type: name, reason: name === "session_start" ? "reload" : "quit" }, ctx as never);
		}
	};
	const notices = () => ctx.ui.notify.mock.calls.map((call: unknown[]) => call[0] as string);
	const sent = () => vi.mocked(pi.sendMessage).mock.calls.map((call) => (call as unknown as [Sent])[0]);
	return { pi, ctx, completeSimple, runCommand, settle, lifecycle, notices, sent };
}

const store = async () => (await import("./store.js")).goalStore();

beforeEach(() => {
	rmSync(CONFIG_PATH, { force: true });
	writeConfig({ judgeModel: "judge/j" });
	exec.fn = undefined;
});

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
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
			c1: "npm test",
			c2: "npm run lint",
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

	it("asks again for a changed command at resume, and a newly accepted command makes a blocked goal active", async () => {
		const fn = runner({ "npm test": [{ exitCode: 1 }] });
		const owner = setup({ accept: false });
		await owner.runCommand("--workstream api ship | tests pass check: `npm test`");
		await owner.settle();
		expect(owner.notices().at(-1)).toContain("Goal blocked");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
		// An old acceptance of another text does not cover this command.
		desk.updateGoal(row!.id, { acceptedCommands: { c1: "npm test --old" } });

		const other = setup({ sessionId: "sess2" });
		await other.runCommand("resume api");
		expect(other.ctx.ui.select).toHaveBeenCalledTimes(1);
		expect(desk.getGoal(row!.id)).toMatchObject({ status: "active", acceptedCommands: { c1: "npm test" } });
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
		expect(notices().at(-1)).toBe("Goal not met (2/3): c1 (regression): exit 1; c2 (fail): no docs");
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
});
