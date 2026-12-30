import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SETTLE_DELAY_MS, turnScheduler } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import goalExtension, { clampReason, GOAL_COMMAND, GOAL_CONTINUE_MESSAGE_TYPE, JUDGE_TIMEOUT_MS } from "./index.js";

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

function writeConfig(config: Record<string, unknown>): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify(config), "utf-8");
}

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

let entryCount = 0;
function assistantEntry(text: string) {
	entryCount += 1;
	return {
		type: "message",
		id: `e${entryCount}`,
		timestamp: new Date().toISOString(),
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			timestamp: Date.now(),
		},
	};
}

function response(text: string, overrides: Record<string, unknown> = {}) {
	return {
		role: "assistant",
		content: text === "" ? [] : [{ type: "text", text }],
		stopReason: "stop",
		...overrides,
	} as never;
}

/** A judge reply with one verdict per `[id, verdict, reason]`. */
function verdicts(...items: Array<[string, string, string]>): string {
	return JSON.stringify({ verdicts: items.map(([id, verdict, reason]) => ({ id, verdict, reason })) });
}

function setup(
	options: {
		reply?: (...args: any[]) => Promise<unknown>;
		branch?: unknown[];
		runText?: string;
		sessionId?: string;
		/** False when no extension registered /desk (mono-desk is not loaded). */
		desk?: boolean;
	} = {},
) {
	const { pi, captured } = createMockPi({ getCommands: vi.fn(() => (options.desk === false ? [] : [DESK_COMMAND])) });
	goalExtension(pi);
	const completeSimple = vi.fn(options.reply ?? (async () => response(verdicts(["c1", "fail", "missing tests"]))));
	const branch: unknown[] = options.branch ?? [assistantEntry("before the goal")];
	const ctx = createMockCtx({
		hasUI: true,
		mode: "tui",
		model,
		models: [model, judgeModel],
		sessionId: options.sessionId ?? "sess1",
		branch: branch as never,
	}) as never as {
		ui: { notify: ReturnType<typeof vi.fn> };
		model: unknown;
		modelRegistry: object;
		sessionManager: { getSessionId(): string };
	};
	Object.defineProperty(ctx.modelRegistry, "runtime", {
		value: { completeSimple },
		configurable: true,
	});
	const command = captured.commands.get(GOAL_COMMAND);
	const runCommand = async (args: string) => {
		if (!command) throw new Error("goal command is not registered");
		await command.handler(args, ctx as never);
	};
	/** Start a run: the extension records the leaf id, as Pi does before each run. */
	const startRun = async () => {
		for (const handler of captured.events.get("before_agent_start") ?? []) {
			await handler({ type: "before_agent_start", messageType: "user", prompt: "go" }, ctx as never);
		}
	};
	const settleOnly = async (aborted = false) => {
		for (const handler of captured.events.get("agent_settled") ?? []) {
			await handler({ type: "agent_settled", aborted }, ctx as never);
		}
		await flushTurns(pi, ctx);
	};
	/** One whole run: start, the entries it adds (by default one assistant answer), then settle. */
	const settle = async (aborted = false, entries?: unknown[]) => {
		await startRun();
		branch.push(...(entries ?? [assistantEntry(options.runText ?? "Done: tests pass")]));
		await settleOnly(aborted);
	};
	const notices = () => ctx.ui.notify.mock.calls.map((call: unknown[]) => call[0] as string);
	const lifecycle = async (name: "session_start" | "session_shutdown") => {
		for (const handler of captured.events.get(name) ?? []) {
			await handler({ type: name, reason: name === "session_start" ? "reload" : "quit" }, ctx as never);
		}
	};
	return { pi, captured, ctx, branch, completeSimple, runCommand, startRun, settle, settleOnly, notices, lifecycle };
}

beforeEach(() => {
	rmSync(CONFIG_PATH, { force: true });
	writeConfig({ judgeModel: "judge/j" });
});

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
});

describe("mono-goal extension", () => {
	it("registers the /goal command and lifecycle hooks", () => {
		const { captured } = setup();
		expect(captured.commands.has(GOAL_COMMAND)).toBe(true);
		expect(captured.events.get("agent_settled")).toHaveLength(1);
		expect(captured.events.get("input")).toHaveLength(1);
		// The goal's own handler and the state note of @hs1n/mono-turn-kit.
		expect(captured.events.get("before_agent_start")).toHaveLength(2);
		expect(captured.events.get("session_start")).toHaveLength(1);
		expect(captured.events.get("session_shutdown")).toHaveLength(1);
	});

	it("sets, shows and clears a goal", async () => {
		const { runCommand, notices } = setup();
		await runCommand("");
		expect(notices().at(-1)).toContain("No active goal");
		await runCommand("finish the migration");
		expect(notices().at(-1)).toBe(
			"Goal set (max 3 continuations, max cost $1.00, workstream test-cwd/finish-the-migration): finish the migration",
		);
		await runCommand("");
		expect(notices().at(-1)).toBe(
			"Goal (0/3 continuations, cost $0.00/$1.00, workstream test-cwd/finish-the-migration): finish the migration",
		);
		await runCommand("off");
		expect(notices().at(-1)).toBe("Goal cleared");
	});

	it("reads maxTurns from the config file and lets --max override it", async () => {
		writeConfig({ maxTurns: 5, judgeModel: "judge/j" });
		const { runCommand, notices } = setup();
		await runCommand("from config");
		expect(notices().at(-1)).toBe(
			"Goal set (max 5 continuations, max cost $1.00, workstream test-cwd/from-config): from config",
		);
		await runCommand("--max 2 from flag");
		expect(notices().at(-1)).toBe(
			"Goal set (max 2 continuations, max cost $1.00, workstream test-cwd/from-flag): from flag",
		);
	});

	it("sets a goal from a ticket under cwd and reports a ticket error", async () => {
		const project = join(process.env.HOME!, "goal-project");
		mkdirSync(project, { recursive: true });
		writeFileSync(join(project, "01-x.md"), "# 01: Ship X\n\n- [ ] tests pass check: `npm test`\n- [ ] docs\n");
		const { runCommand, notices, ctx } = setup();
		(ctx as unknown as { cwd: string }).cwd = project;
		await runCommand("--ticket 01-x.md");
		expect(notices().at(-1)).toBe(
			"Goal set (max 3 continuations, max cost $1.00, workstream goal-project/ship-x): Ship X",
		);
		await runCommand("");
		expect(notices().at(-1)).toBe(
			"Goal (0/3 continuations, cost $0.00/$1.00, workstream goal-project/ship-x): Ship X\n\nCriteria:\n- c1: tests pass (check: `npm test`)\n- c2: docs",
		);
		await runCommand("--ticket ../escape.md");
		expect(notices().at(-1)).toBe("Ticket path is outside the project directory: ../escape.md");
		await runCommand("");
		expect(notices().at(-1)).toContain("Ship X");
	});

	it("keeps the goal without checking when a settled event is aborted", async () => {
		const { runCommand, settle, completeSimple, pi, notices } = setup();
		await runCommand("finish");
		await settle(true);
		expect(completeSimple).not.toHaveBeenCalled();
		expect(pi.sendMessage).not.toHaveBeenCalled();
		await runCommand("");
		expect(notices().at(-1)).toBe("Goal (0/3 continuations, cost $0.00/$1.00, workstream test-cwd/finish): finish");
	});

	it("clears the goal and stops checking when it is achieved", async () => {
		const { runCommand, settle, completeSimple, pi, notices } = setup({
			reply: async () => response(verdicts(["c1", "pass", "tests pass"])),
		});
		await runCommand("make tests pass");
		await settle();
		expect(notices().at(-1)).toBe("Goal achieved: make tests pass");
		expect(pi.sendMessage).not.toHaveBeenCalled();
		const [, , options] = completeSimple.mock.calls[0] as unknown as [
			unknown,
			unknown,
			{ sessionId: string; signal?: AbortSignal },
		];
		expect(options.sessionId).toBe("sess1-goal");
		expect(options.signal).toBeInstanceOf(AbortSignal);

		await settle();
		expect(completeSimple).toHaveBeenCalledTimes(1);
	});

	describe("a limit stop without /desk", () => {
		const withoutDesk = "Run /goal resume api to continue with the same limits, or /goal off to stop the goal";

		it("tells how to go on without /desk in the stop notice and in the status", async () => {
			const { runCommand, settle, notices } = setup({ desk: false });
			await runCommand("--max 1 --workstream api make tests pass");
			await settle();
			await settle();
			const notice = notices().at(-1);
			const id = await heldDecisionId();
			expect(id).toBeTypeOf("number");
			expect(notice).toContain(`Waiting on desk decision #${id}. ${withoutDesk}.`);
			expect(notice).not.toContain("/desk");

			await runCommand("");
			expect(notices().at(-1)).toContain(`waiting on desk decision #${id}, it needs the user:`);
			expect(notices().at(-1)).toContain(`. ${withoutDesk}: make tests pass`);
			expect(notices().at(-1)).not.toContain("/desk");
		});

		it("does not count a skill or a prompt named desk as the /desk command", async () => {
			const { pi, runCommand, settle, notices } = setup();
			vi.mocked(pi.getCommands).mockReturnValue([
				{ name: "desk", source: "skill", sourceInfo: {} },
				{ name: "desk", source: "prompt", sourceInfo: {} },
			] as never);
			await runCommand("--max 1 --workstream api make tests pass");
			await settle();
			await settle();
			expect(notices().at(-1)).toContain(withoutDesk);
			expect(notices().at(-1)).not.toContain("/desk");
		});

		it("counts a host that cannot list its commands as one without /desk", async () => {
			const { pi, runCommand, settle, notices } = setup();
			vi.mocked(pi.getCommands).mockImplementation(() => {
				throw new Error("no session");
			});
			await runCommand("--max 1 --workstream api make tests pass");
			await settle();
			await settle();
			expect(notices().at(-1)).toMatch(/^Goal blocked, it needs the user: continuation limit reached: 1 of 1\./);
			expect(notices().at(-1)).toContain(withoutDesk);
			expect(notices().at(-1)).not.toContain("/desk");
		});
	});

	it("continues an unmet goal up to 3 continuations then stops for the user", async () => {
		const { runCommand, settle, completeSimple, pi, notices } = setup();
		await runCommand("--max-attempts 10 --max-stale 10 make tests pass");

		for (const expected of [1, 2, 3]) {
			await settle();
			expect(pi.sendMessage).toHaveBeenCalledTimes(expected);
			const [message, options] = vi.mocked(pi.sendMessage).mock.calls.at(-1) as unknown as [
				{ customType: string; content: string; details: Record<string, unknown> },
				unknown,
			];
			expect(message.customType).toBe(GOAL_CONTINUE_MESSAGE_TYPE);
			expect(message.content).toContain("make tests pass");
			expect(message.content).toContain("missing tests");
			expect(message.details).toMatchObject({ continuation: expected, maxTurns: 3 });
			expect(options).toEqual({ triggerTurn: true, deliverAs: "followUp" });
			expect(notices().at(-1)).toBe(`Goal not met (${expected}/3): c1 (fail): missing tests`);
		}

		await settle();
		await expectStopNotice(notices().at(-1), "continuation limit reached: 3 of 3", "c1 (fail): missing tests");
		expect(pi.sendMessage).toHaveBeenCalledTimes(3);

		await settle();
		expect(completeSimple).toHaveBeenCalledTimes(4);
		expect(pi.sendMessage).toHaveBeenCalledTimes(3);
	});

	describe("a continuation that Pi delivers late", () => {
		type Sent = { customType: string; content: string; display: boolean; details: Record<string, unknown> };
		const beforeStart = async (captured: ReturnType<typeof setup>["captured"], event: Record<string, unknown>) => {
			let result: unknown;
			for (const handler of captured.events.get("before_agent_start") ?? []) {
				result = (await handler({ type: "before_agent_start", ...event }, {} as never)) ?? result;
			}
			return result as { message?: Sent } | undefined;
		};
		const lastSent = (pi: ReturnType<typeof setup>["pi"]) =>
			(vi.mocked(pi.sendMessage).mock.calls.at(-1) as unknown as [Sent])[0];

		it("runs unchanged when nothing happened since it was queued", async () => {
			const { runCommand, settle, pi, captured } = setup();
			await runCommand("make tests pass");
			await settle();
			expect(await beforeStart(captured, { messageType: "custom", message: lastSent(pi) })).toBeUndefined();
		});

		const input = async (captured: ReturnType<typeof setup>["captured"], source: string) => {
			for (const handler of captured.events.get("input") ?? []) {
				await handler({ type: "input", text: "hi", source }, {} as never);
			}
		};

		it("runs unchanged after a user message another extension sent", async () => {
			const { runCommand, settle, pi, captured } = setup();
			await runCommand("make tests pass");
			await settle();
			const queued = lastSent(pi);
			await input(captured, "extension");
			await beforeStart(captured, { messageType: "user", prompt: "from an extension" });
			expect(await beforeStart(captured, { messageType: "custom", message: queued })).toBeUndefined();
		});

		it("gives its count and attempts back when defused, so the limits it reached lift", async () => {
			const { runCommand, settle, pi, captured, notices } = setup();
			await runCommand("--max 2 --max-stale 10 make tests pass");
			await settle(); // continuation A, counted 1/2, then deferred by Pi
			const late = lastSent(pi);
			await input(captured, "interactive");
			await settle(); // continuation B, counted 2/2
			await settle(); // B ran and the goal is still not met
			await expectStopNotice(
				notices().at(-1),
				"attempt limit reached: c1 still fails after 2 continuations that named it (also: continuations)",
				"c1 (fail): missing tests",
			);

			const replaced = await beforeStart(captured, { messageType: "custom", message: late });
			expect(replaced?.message?.content).toContain("no longer applies");
			await runCommand("");
			expect(notices().at(-1)).toBe(
				"Goal (1/2 continuations, cost $0.00/$1.00, attempts c1 1/2, workstream test-cwd/make-tests-pass): make tests pass",
			);
			const desk = await (await import("./store.js")).goalStore();
			expect(desk.listGoalsByOwner("sess1", ["active"])[0]).toMatchObject({
				continuations: 1,
				attempts: { c1: 1 },
			});
			expect(desk.listGoalsByOwner("sess1", ["active"])[0].blockedReason).toBeUndefined();
			expect(desk.getWorkstream("test-cwd/make-tests-pass").status).toBe("active");
		});

		it("gives attempts back but stays blocked when another limit stopped the goal", async () => {
			const { runCommand, settle, pi, captured, notices } = setup();
			await runCommand("--max 2 make tests pass");
			await settle();
			const late = lastSent(pi);
			await input(captured, "interactive");
			await settle();
			await settle();
			expect(notices().at(-1)).toContain("(also: no progress, continuations)");
			await beforeStart(captured, { messageType: "custom", message: late });
			await runCommand("");
			expect(notices().at(-1)).toMatch(
				/^Goal blocked \(1\/2 continuations, cost \$0\.00\/\$1\.00, attempts c1 1\/2,/,
			);
		});

		it("is replaced by a do-nothing note after user input, a cleared goal or a new goal", async () => {
			for (const between of ["user", "/goal off", "/goal other"]) {
				const { runCommand, settle, pi, captured } = setup();
				await runCommand("make tests pass");
				await settle();
				const queued = lastSent(pi);
				if (between === "user") await input(captured, "interactive");
				else await runCommand(between.slice("/goal ".length));
				const replaced = await beforeStart(captured, { messageType: "custom", message: queued });
				expect(replaced?.message?.content).toContain("no longer applies");
				expect(replaced?.message?.content).not.toContain("make tests pass");
			}
		});
	});

	it("puts the judge's reason on one bounded line", async () => {
		expect(clampReason("line one\n\nrun \u001b[2J rm -rf")).toBe("line one run [2J rm -rf");
		expect(clampReason("x".repeat(500))).toHaveLength(200);
		const emoji = clampReason("😀".repeat(300));
		expect(Array.from(emoji)).toHaveLength(200);
		expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
		const { runCommand, settle, pi } = setup({
			reply: async () => response(verdicts(["c1", "fail", "a\nb"])),
		});
		await runCommand("ship it");
		await settle();
		const [message] = vi.mocked(pi.sendMessage).mock.calls.at(-1) as unknown as [{ content: string }];
		expect(message.content).toContain("Reason: a b\n");
		expect(message.content).toContain("c1 (fail): ship it");
	});

	it("gives up on a judge call that does not answer in time", async () => {
		vi.useFakeTimers();
		try {
			const { runCommand, settle, notices, pi } = setup({
				reply: (_model: unknown, _context: unknown, options: { signal: AbortSignal }) =>
					new Promise((resolve) =>
						options.signal.addEventListener("abort", () => resolve(response("", { stopReason: "aborted" }))),
					),
			});
			await runCommand("ship it");
			const settled = settle();
			await vi.advanceTimersByTimeAsync(JUDGE_TIMEOUT_MS);
			await settled;
			expect(notices().at(-1)).toBe("Goal check failed: judge call timed out after 60s");
			expect(pi.sendMessage).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("honours --max 1 and clears the goal on a later achieved verdict", async () => {
		let achieved = false;
		const { runCommand, settle, pi, notices } = setup({
			reply: async () =>
				response(achieved ? verdicts(["c1", "pass", "done"]) : verdicts(["c1", "fail", "one more step"])),
		});
		await runCommand("--max 1 finish it");
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(notices().at(-1)).toBe("Goal not met (1/1): c1 (fail): one more step");

		achieved = true;
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(notices().at(-1)).toBe("Goal achieved: finish it");
	});

	it("does not continue when the judge call fails and keeps the goal for the next run", async () => {
		let fail = true;
		const { runCommand, settle, pi, notices } = setup({
			reply: async () => {
				if (fail) throw new Error("network down");
				return response(verdicts(["c1", "pass", "done"]));
			},
		});
		await runCommand("finish");
		await settle();
		expect(notices().at(-1)).toBe("Goal check failed: network down");
		expect(pi.sendMessage).not.toHaveBeenCalled();

		fail = false;
		await settle();
		expect(notices().at(-1)).toBe("Goal achieved: finish");
	});

	it("aborts the judge call and drops its result when the goal is cleared", async () => {
		let resolveCall: ((value: unknown) => void) | undefined;
		let signal: AbortSignal | undefined;
		const { runCommand, startRun, settleOnly, pi, notices } = setup({
			reply: (_model, _context, options) => {
				signal = (options as { signal?: AbortSignal }).signal;
				return new Promise((resolve) => {
					resolveCall = resolve;
				});
			},
		});
		await runCommand("finish");
		await startRun();
		const pending = settleOnly();
		// The check opens the store before the judge call starts.
		await vi.waitFor(() => expect(signal).toBeDefined());
		await runCommand("off");
		expect(signal?.aborted).toBe(true);
		resolveCall?.(response(verdicts(["c1", "fail", "missing"])));
		await pending;
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(notices()).toContain("Goal cleared");
		expect(notices().some((line) => line.includes("Goal not met"))).toBe(false);
	});

	it("drops an old goal's result when the goal is replaced mid-call", async () => {
		let resolveCall: ((value: unknown) => void) | undefined;
		let signal: AbortSignal | undefined;
		let calls = 0;
		const { runCommand, settle, startRun, settleOnly, completeSimple, pi } = setup({
			reply: (_model, _context, options) => {
				calls += 1;
				signal = (options as { signal?: AbortSignal }).signal;
				if (calls === 1) {
					return new Promise((resolve) => {
						resolveCall = resolve;
					});
				}
				return Promise.resolve(response(verdicts(["c1", "fail", "still missing"])));
			},
		});
		await runCommand("old goal");
		await startRun();
		const pending = settleOnly();
		// The check opens the store before the judge call starts.
		await vi.waitFor(() => expect(signal).toBeDefined());
		await runCommand("new goal");
		expect(signal?.aborted).toBe(true);
		resolveCall?.(response(verdicts(["c1", "fail", "old missing"])));
		await pending;
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(completeSimple).toHaveBeenCalledTimes(1);
		await settle();
		const [message] = vi.mocked(pi.sendMessage).mock.calls.at(-1) as unknown as [
			{ content: string; details: { goal: string } },
		];
		expect(message.details.goal).toBe("new goal");
		expect(message.content).toContain("new goal");
	});

	it("ignores an overlapping settled event while a check is running", async () => {
		let resolveCall: ((value: unknown) => void) | undefined;
		const { runCommand, startRun, settleOnly, completeSimple, pi } = setup({
			reply: () =>
				new Promise((resolve) => {
					resolveCall = resolve;
				}),
		});
		await runCommand("finish");
		await startRun();
		const first = settleOnly();
		await settleOnly();
		expect(completeSimple).toHaveBeenCalledTimes(1);
		resolveCall?.(response(verdicts(["c1", "pass", "done"])));
		await first;
		expect(pi.sendMessage).not.toHaveBeenCalled();
	});

	it("skips the check when the session has no model or no runtime facade", async () => {
		const noModel = setup();
		noModel.ctx.model = undefined;
		await noModel.runCommand("finish");
		await noModel.settle();
		expect(noModel.notices().at(-1)).toContain("no session model");
		expect(noModel.completeSimple).not.toHaveBeenCalled();

		const noRuntime = setup();
		Object.defineProperty(noRuntime.ctx.modelRegistry, "runtime", { value: undefined, configurable: true });
		await noRuntime.runCommand("finish");
		await noRuntime.settle();
		expect(noRuntime.notices().at(-1)).toContain("no model runtime");
	});

	it("skips the check when the latest assistant message has no text", async () => {
		const { runCommand, settle, completeSimple, notices } = setup({ runText: "" });
		await runCommand("finish");
		await settle();
		expect(completeSimple).not.toHaveBeenCalled();
		expect(notices().at(-1)).toBe(
			"Goal set (max 3 continuations, max cost $1.00, workstream test-cwd/finish): finish",
		);
	});

	it("drops the goal from memory on session_shutdown, and session_start loads only this session's goal", async () => {
		const { ctx, runCommand, notices, lifecycle } = setup();
		await runCommand("finish");
		await lifecycle("session_shutdown");
		await runCommand("");
		expect(notices().at(-1)).toContain("No active goal");

		// A new session has a new id: the goal of the old one is not loaded.
		vi.mocked(ctx.sessionManager.getSessionId).mockReturnValue("sess2");
		await lifecycle("session_start");
		await runCommand("");
		expect(notices().at(-1)).toContain("No active goal");

		// The same id (a /reload or a resumed session) loads it again.
		vi.mocked(ctx.sessionManager.getSessionId).mockReturnValue("sess1");
		await lifecycle("session_start");
		expect(notices().at(-1)).toBe(
			"Goal restored: Goal (0/3 continuations, cost $0.00/$1.00, workstream test-cwd/finish): finish",
		);
	});
});

describe("mono-goal per-criterion check", () => {
	type Sent = {
		customType: string;
		content: string;
		details: { generation?: number; verdicts: Array<{ id: string; verdict: string }> };
	};
	const lastSent = (pi: ReturnType<typeof setup>["pi"]) =>
		(vi.mocked(pi.sendMessage).mock.calls.at(-1) as unknown as [Sent])[0];
	const judgeInput = (completeSimple: ReturnType<typeof setup>["completeSimple"]) =>
		(completeSimple.mock.calls[0] as unknown as [unknown, { messages: Array<{ content: string }> }])[1].messages[0]
			.content;

	it("judges only the judgment criteria on the judge model and names each criterion that did not pass", async () => {
		const { runCommand, settle, completeSimple, pi, notices } = setup({
			reply: async () =>
				response(verdicts(["c2", "pass", "docs written"], ["c3", "fail", "the README is unchanged"])),
		});
		await runCommand("ship X | tests pass check: `npm test` | docs updated | the README names it");
		await settle();
		const [calledModel] = completeSimple.mock.calls[0] as unknown as [unknown];
		expect(calledModel).toBe(judgeModel);
		const input = judgeInput(completeSimple);
		expect(input).toContain('<criterion id="c2">docs updated</criterion>');
		expect(input).toContain('<criterion id="c3">the README names it</criterion>');
		expect(input).not.toContain('id="c1"');

		// c1 needs the user (its command is not accepted), so the continuation leaves it out.
		const sent = lastSent(pi);
		expect(sent.content).not.toContain("c1");
		expect(sent.content).not.toContain("the user has not accepted this command");
		expect(sent.content).toContain("c3 (fail): the README names it");
		expect(sent.content).toContain("Reason: the README is unchanged");
		expect(sent.content).not.toContain("c2");
		expect(sent.details.verdicts.map((v) => v.id)).toEqual(["c3"]);
		expect(notices().at(-1)).toBe(
			"Goal not met (1/3): c1 (unknown): the user has not accepted this command; c3 (fail): the README is unchanged",
		);
	});

	it("achieves a goal only when every criterion passes", async () => {
		const { runCommand, settle, pi, notices } = setup({
			reply: async () => response(verdicts(["c1", "pass", "ok"], ["c2", "pass", "ok"])),
		});
		await runCommand("ship X | docs updated | tests added");
		await settle();
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(notices().at(-1)).toBe("Goal achieved: ship X");
	});

	it("judges only the entries of the run, not older ones", async () => {
		const { runCommand, settle, completeSimple } = setup({ branch: [assistantEntry("OLD RUN TEXT")] });
		await runCommand("finish");
		await settle(false, [
			{
				type: "message",
				id: "call-entry",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "npm test" } }],
				},
			},
			{
				type: "message",
				id: "result-entry",
				message: {
					role: "toolResult",
					toolCallId: "t1",
					toolName: "bash",
					content: [{ type: "text", text: "12 passed" }],
					isError: false,
					details: { truncation: { truncated: true } },
				},
			},
			assistantEntry("NEW RUN TEXT"),
		]);
		const input = judgeInput(completeSimple);
		expect(input).toContain("NEW RUN TEXT");
		expect(input).toContain("12 passed");
		expect(input).toContain("[output cut by host]");
		expect(input).not.toContain("OLD RUN TEXT");
	});

	it("gives unknown without a judge call when the run start is not on the branch", async () => {
		const { runCommand, startRun, settleOnly, branch, completeSimple, pi } = setup();
		await runCommand("finish");
		await startRun();
		// A tree navigation: the branch no longer holds the entry the run started from.
		branch.splice(0, branch.length, assistantEntry("on another branch"));
		await settleOnly();
		expect(completeSimple).not.toHaveBeenCalled();
		expect(lastSent(pi).content).toContain("c1 (unknown): finish");
		expect(lastSent(pi).content).toContain("start of this run is not on the branch");
	});

	it("blocks without a continuation when no judge model is set, and stays silent after that", async () => {
		writeConfig({});
		const { runCommand, settle, completeSimple, pi, notices } = setup();
		await runCommand("finish");
		await settle();
		expect(completeSimple).not.toHaveBeenCalled();
		expect(pi.sendMessage).not.toHaveBeenCalled();
		const blocked =
			"Goal blocked, it needs the user: c1 (unknown): the judge model is not available: no judgeModel is set in ~/.config/mono-goal/config.json";
		expect(notices().at(-1)).toBe(blocked);
		const count = notices().length;
		await settle();
		expect(notices()).toHaveLength(count);
		await runCommand("");
		expect(notices().at(-1)).toContain(
			"Goal blocked (0/3 continuations, cost $0.00/$1.00, workstream test-cwd/finish), it needs the user: c1 (unknown): the judge model",
		);
		expect(notices().at(-1)).toContain(
			"Set the goal again after the fix, or run /goal resume test-cwd/finish: finish",
		);

		await runCommand("another goal");
		await settle();
		const blockNotices = notices().filter(
			(line) => line.startsWith("Goal blocked") && !line.includes("Set the goal again"),
		);
		expect(blockNotices).toHaveLength(2);
		expect(pi.sendMessage).not.toHaveBeenCalled();
	});

	it("refuses the session model and an unknown model as judge", async () => {
		for (const [key, text] of [
			["test/m", "is the session model"],
			["judge/missing", "is not an available model"],
		]) {
			writeConfig({ judgeModel: key });
			const { runCommand, settle, completeSimple, notices, pi } = setup();
			await runCommand("finish");
			await settle();
			expect(completeSimple).not.toHaveBeenCalled();
			expect(pi.sendMessage).not.toHaveBeenCalled();
			expect(notices().at(-1)).toContain(text);
			expect(notices().at(-1)?.startsWith("Goal blocked")).toBe(true);
		}
	});

	it("blocks a goal of command criteria only, with no judge call and no continuation", async () => {
		writeConfig({});
		const { runCommand, settle, completeSimple, pi, notices } = setup();
		await runCommand("ship | tests pass check: `npm test`");
		await settle();
		expect(completeSimple).not.toHaveBeenCalled();
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(notices().at(-1)).toBe(
			"Goal blocked, it needs the user: c1 (unknown): the user has not accepted this command",
		);
		await runCommand("");
		expect(notices().at(-1)).toContain("Goal blocked");
	});

	it("does not use the budget on a block, and a defused continuation does not revive it", async () => {
		let docsDone = false;
		const { runCommand, settle, pi, captured, notices } = setup({
			reply: async () => response(verdicts(["c2", docsDone ? "pass" : "fail", docsDone ? "written" : "no docs"])),
		});
		await runCommand("ship | tests pass check: `npm test` | docs written");
		await settle();
		const late = (vi.mocked(pi.sendMessage).mock.calls.at(-1) as unknown as [Sent])[0];
		docsDone = true;
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(notices().at(-1)).toBe(
			"Goal blocked, it needs the user: c1 (unknown): the user has not accepted this command",
		);
		for (const handler of captured.events.get("before_agent_start") ?? []) {
			await handler({ type: "before_agent_start", messageType: "custom", message: late }, {} as never);
		}
		await runCommand("");
		expect(notices().at(-1)).toContain("Goal blocked");
	});

	it("continues with unknown verdicts on an unreadable judge reply", async () => {
		const { runCommand, settle, pi } = setup({ reply: async () => response("maybe later") });
		await runCommand("finish");
		await settle();
		expect(lastSent(pi).content).toContain("unreadable judge reply: maybe later");
	});

	it("carries a pass over an unreadable reply when the judge answers keep", async () => {
		const replies = [
			verdicts(["c1", "pass", "tests ran"], ["c2", "fail", "no docs"]),
			"maybe later",
			verdicts(["c1", "keep", "nothing new"], ["c2", "pass", "docs written"]),
		];
		let call = 0;
		const { runCommand, settle, completeSimple, notices } = setup({
			reply: async () => response(replies[call++]),
		});
		await runCommand("ship | tests added | docs written");
		await settle();
		expect(judgeInput(completeSimple)).not.toContain("<previous_verdicts>");
		await settle();
		await settle();
		const third = (completeSimple.mock.calls[2] as unknown as [unknown, { messages: Array<{ content: string }> }])[1]
			.messages[0].content;
		expect(third).toContain('<verdict id="c1" value="pass">tests ran</verdict>');
		expect(third).toContain('<verdict id="c2" value="fail">no docs</verdict>');
		expect(notices().at(-1)).toBe("Goal achieved: ship");
	});

	it("reports a pass that now fails as a regression", async () => {
		const replies = [
			verdicts(["c1", "pass", "tests ran"], ["c2", "fail", "no docs"]),
			verdicts(["c1", "fail", "the docs change broke a test"], ["c2", "pass", "docs written"]),
		];
		let call = 0;
		const { runCommand, settle, pi, notices } = setup({ reply: async () => response(replies[call++]) });
		await runCommand("ship | tests pass | docs written");
		await settle();
		await settle();
		await expectStopNotice(
			notices().at(-1),
			"regression: c1 passed before and now fails",
			"c1 (regression): the docs change broke a test",
		);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);

		writeConfig({ judgeModel: "judge/j", stopOnRegression: false });
		call = 0;
		const on = setup({ reply: async () => response(replies[call++]) });
		await on.runCommand("ship | tests pass | docs written");
		await on.settle();
		await on.settle();
		expect(on.notices().at(-1)).toBe("Goal not met (2/3): c1 (regression): the docs change broke a test");
		expect(lastSent(on.pi).content).toContain("- c1 (regression): tests pass");
	});
});

describe("mono-goal usage reporting", () => {
	const usage = {
		input: 20,
		output: 3,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 23,
		cost: { input: 0.2, output: 0.3, cacheRead: 0, cacheWrite: 0, total: 0.5 },
	};

	it("records the judge call's usage in the parent session", async () => {
		const { runCommand, settle, captured } = setup({
			reply: async () =>
				response(verdicts(["c1", "pass", "done"]), {
					usage,
					provider: "test",
					model: "m",
					responseModel: "m-2026",
				}),
		});
		await runCommand("finish the migration");
		await settle();
		expect(captured.usage).toEqual([
			{ kind: "goal", provider: "test", model: "m-2026", usage, note: "goal check: finish the migration" },
		]);
		// The verdict is still handled as before.
		expect(captured.usage).toHaveLength(1);
	});

	it("records no usage when the judge response carries none", async () => {
		const { runCommand, settle, captured } = setup();
		await runCommand("finish the migration");
		await settle();
		expect(captured.usage).toEqual([]);
	});
});

describe("mono-goal store across sessions", () => {
	const store = async () => (await import("./store.js")).goalStore();

	it("stores the goal under a workstream, and the state after each check", async () => {
		const { runCommand, settle, notices } = setup({
			reply: async () => response(verdicts(["c1", "pass", "seen"], ["c2", "fail", "no docs"])),
		});
		await runCommand("ship it | tests pass | docs written");
		expect(notices().at(-1)).toBe(
			"Goal set (max 3 continuations, max cost $1.00, workstream test-cwd/ship-it): ship it",
		);
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(row).toMatchObject({
			workstream: "test-cwd/ship-it",
			title: "ship it",
			ownerSession: "sess1",
			maxTurns: 3,
		});
		expect(row.criteria.map((c) => c.id)).toEqual(["c1", "c2"]);
		const workstream = desk.getWorkstream("test-cwd/ship-it");
		expect(workstream).toMatchObject({ status: "active", next: "ship it" });
		expect(workstream.source).toBeUndefined();

		await settle();
		expect(desk.getGoal(row.id)).toMatchObject({ continuations: 1, status: "active" });
		expect(desk.lastVerdicts(row.id).map((v) => [v.criterionId, v.verdict, v.reason])).toEqual([
			["c1", "pass", "seen"],
			["c2", "fail", "no docs"],
		]);
	});

	it("reloads the verdicts, so a pass that fails after a reload is a regression", async () => {
		let reply = verdicts(["c1", "pass", "seen"], ["c2", "fail", "no docs"]);
		const { runCommand, settle, notices, lifecycle } = setup({ reply: async () => response(reply) });
		await runCommand("ship it | tests pass | docs written");
		await settle();
		await lifecycle("session_shutdown");
		await lifecycle("session_start");
		expect(notices().at(-1)).toBe(
			"Goal restored: Goal (1/3 continuations, cost $0.00/$1.00, attempts c2 1/2, workstream test-cwd/ship-it): ship it\n\nCriteria:\n- c1: tests pass\n- c2: docs written",
		);
		reply = verdicts(["c1", "fail", "tests broke"], ["c2", "fail", "no docs"]);
		await settle();
		expect(notices().at(-1)).toContain("regression: c1 passed before and now fails");
	});

	it("marks the workstream blocked at a stop for the user, and done when achieved", async () => {
		writeConfig({});
		const blocked = setup();
		await blocked.runCommand("--workstream api finish");
		await blocked.settle();
		const desk = await store();
		expect(desk.getWorkstream("api").status).toBe("blocked");
		expect(desk.listGoalsByOwner("sess1", ["blocked"])[0]).toMatchObject({
			workstream: "api",
			blockedReason: expect.stringContaining("c1 (unknown)"),
		});

		writeConfig({ judgeModel: "judge/j" });
		const done = setup({ reply: async () => response(verdicts(["c1", "pass", "ok"])) });
		await done.runCommand("--workstream web finish");
		await done.settle();
		expect(done.notices().at(-1)).toBe("Goal achieved: finish");
		expect(desk.getWorkstream("web").status).toBe("done");
		expect(desk.listGoalsByOwner("sess1", ["achieved"]).map((g) => g.workstream)).toEqual(["web"]);
	});

	it("clears the stored goal with /goal off, and a new goal clears the one it replaces", async () => {
		const { runCommand, lifecycle, notices } = setup();
		await runCommand("first goal");
		await runCommand("second goal");
		const desk = await store();
		expect(desk.listGoalsByOwner("sess1", ["cleared"]).map((g) => g.workstream)).toEqual(["test-cwd/first-goal"]);
		await runCommand("off");
		expect(desk.listGoalsByOwner("sess1", ["active", "blocked", "exhausted"])).toEqual([]);
		expect(desk.getWorkstream("test-cwd/second-goal").status).toBe("active");
		await lifecycle("session_start");
		await runCommand("");
		expect(notices().at(-1)).toContain("No active goal");
	});

	it("lets another session resume the goal, and the old owner stops at its next check", async () => {
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("resume nothing-here");
		expect(other.notices().at(-1)).toBe(
			'Goal resume failed: workstream "nothing-here" has no active or blocked goal',
		);
		await other.runCommand("resume api");
		expect(other.notices().at(-1)).toBe(
			"Goal resumed: Goal (0/3 continuations, cost $0.00/$1.00, workstream api): finish",
		);

		await owner.settle();
		expect(owner.completeSimple).not.toHaveBeenCalled();
		expect(owner.pi.sendMessage).not.toHaveBeenCalled();
		expect(owner.notices().at(-1)).toBe(
			"Goal moved to another session (workstream api). This session stops its checks.",
		);
		await owner.runCommand("");
		expect(owner.notices().at(-1)).toContain("No active goal");

		await other.settle();
		expect(other.completeSimple).toHaveBeenCalledTimes(1);
		expect(other.pi.sendMessage).toHaveBeenCalledTimes(1);
		const desk = await store();
		expect(desk.listGoalsByOwner("sess2", ["active"])[0]).toMatchObject({ workstream: "api", continuations: 1 });
	});

	it("lets the old owner clear only its memory after another session took the goal", async () => {
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("resume api");
		await owner.runCommand("off");
		expect(owner.notices().at(-1)).toBe("Goal cleared");
		expect(owner.notices().some((line) => line.includes("Goal store failed"))).toBe(false);
		const desk = await store();
		expect(desk.listGoalsByOwner("sess2", ["active"]).map((g) => g.workstream)).toEqual(["api"]);
	});

	it("drops a judge result when another session took the goal during the call", async () => {
		let resolveCall: ((value: unknown) => void) | undefined;
		const owner = setup({
			reply: () =>
				new Promise((resolve) => {
					resolveCall = resolve;
				}),
		});
		await owner.runCommand("--workstream api finish");
		await owner.startRun();
		owner.branch.push(assistantEntry("Done"));
		const pending = owner.settleOnly();
		await vi.waitFor(() => expect(resolveCall).toBeDefined());
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("resume api");
		resolveCall?.(response(verdicts(["c1", "fail", "missing"])));
		await pending;
		expect(owner.pi.sendMessage).not.toHaveBeenCalled();
		expect(owner.notices().at(-1)).toBe(
			"Goal moved to another session (workstream api). This session stops its checks.",
		);
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess2", ["active"]);
		expect(row.continuations).toBe(0);
		expect(desk.listVerdicts(row.id)).toEqual([]);
	});

	it("does not load a goal whose stored criteria are not readable", async () => {
		const { runCommand, settle, notices, lifecycle, pi } = setup();
		await runCommand("--workstream api finish");
		const desk = await store();
		const { DatabaseSync } = await import("node:sqlite");
		const raw = new DatabaseSync(desk.path);
		raw.exec("UPDATE goals SET criteria = 'not json'");
		raw.close();
		await lifecycle("session_start");
		expect(notices().at(-1)).toBe("Goal not loaded (workstream api): its stored criteria are not readable.");
		await settle();
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(notices().some((line) => line.startsWith("Goal achieved"))).toBe(false);
		expect(desk.getWorkstream("api").status).toBe("active");
	});

	it("refuses /goal on a workstream another session owns, and keeps the current goal", async () => {
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("--workstream web own goal");
		await other.runCommand("--workstream API take over");
		expect(other.notices().at(-1)).toBe(
			"Goal not set: workstream API has an open goal of another session. Run /goal resume API to take it, or name another workstream with --workstream. The current goal is unchanged.",
		);
		await other.runCommand("");
		expect(other.notices().at(-1)).toBe("Goal (0/3 continuations, cost $0.00/$1.00, workstream web): own goal");
		const desk = await store();
		expect(desk.listGoalsByOwner("sess1", ["active"]).map((g) => g.title)).toEqual(["finish"]);
		expect(desk.listGoalsByOwner("sess2", ["active"]).map((g) => g.workstream)).toEqual(["web"]);

		// The goal comes back after a reload: the refused goal changed nothing.
		await other.lifecycle("session_shutdown");
		await other.lifecycle("session_start");
		expect(other.notices().at(-1)).toBe(
			"Goal restored: Goal (0/3 continuations, cost $0.00/$1.00, workstream web): own goal",
		);
	});

	it("caps a config maxTurns above the store limit", async () => {
		writeConfig({ judgeModel: "judge/j", maxTurns: 5000 });
		const { runCommand, notices } = setup();
		await runCommand("--workstream api finish");
		expect(notices().at(-1)).toBe("Goal set (max 1000 continuations, max cost $1.00, workstream api): finish");
		expect((await store()).listGoalsByOwner("sess1", ["active"])[0].maxTurns).toBe(1000);
	});

	it("sends no continuation when the check cannot be saved because another session took the goal", async () => {
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		const desk = await store();
		const saveCheck = desk.saveCheck.bind(desk);
		const spy = vi.spyOn(desk, "saveCheck").mockImplementationOnce((...args) => {
			desk.claimGoal("api", "sess2");
			return saveCheck(...args);
		});
		await owner.settle();
		spy.mockRestore();
		expect(owner.completeSimple).toHaveBeenCalledTimes(1);
		expect(owner.pi.sendMessage).not.toHaveBeenCalled();
		expect(owner.notices().at(-1)).toBe(
			"Goal moved to another session (workstream api). This session stops its checks.",
		);
		const [row] = desk.listGoalsByOwner("sess2", ["active"]);
		expect(row.continuations).toBe(0);
		expect(desk.listVerdicts(row.id)).toEqual([]);
		await owner.runCommand("");
		expect(owner.notices().at(-1)).toContain("No active goal");
	});

	it("stops the check with no judge call when the goal was cleared in another session", async () => {
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		desk.saveCheck(row.id, "sess1", [], { status: "cleared" });
		await owner.settle();
		expect(owner.completeSimple).not.toHaveBeenCalled();
		expect(owner.pi.sendMessage).not.toHaveBeenCalled();
		expect(owner.notices().at(-1)).toBe(
			"Goal ended in another session (workstream api). This session stops its checks.",
		);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "cleared", continuations: 0 });
		expect(desk.listVerdicts(row.id)).toEqual([]);
		await owner.runCommand("");
		expect(owner.notices().at(-1)).toContain("No active goal");
	});

	it("fails a resume when another session wins its save, and sets no goal", async () => {
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		const other = setup({ sessionId: "sess2" });
		const saveCheck = desk.saveCheck.bind(desk);
		const spy = vi.spyOn(desk, "saveCheck").mockImplementationOnce((...args) => {
			desk.claimGoal("api", "sess3");
			return saveCheck(...args);
		});
		await other.runCommand("resume api");
		spy.mockRestore();
		expect(other.notices().at(-1)).toBe(
			"Goal moved to another session (workstream api). This session stops its checks.",
		);
		expect(other.notices().some((line) => line.startsWith("Goal resumed"))).toBe(false);
		expect(desk.getGoal(row.id)).toMatchObject({ ownerSession: "sess3", status: "active" });
		await other.runCommand("");
		expect(other.notices().at(-1)).toContain("No active goal");
	});

	it("clears only the memory with /goal off when the store does not open, and says the stored goal may be open", async () => {
		const { __resetGoalStore } = await import("./store.js");
		const { runCommand, notices } = setup();
		await runCommand("--workstream api finish");
		const blocker = join(process.env.HOME!, "not-a-dir");
		writeFileSync(blocker, "x");
		await __resetGoalStore(join(blocker, "desk.db"));
		await runCommand("off");
		expect(notices().at(-1)).toMatch(
			/^Goal cleared in this session\. The goal store failed, a stored goal may still be open: /,
		);
		expect(notices().some((line) => line === "Goal cleared")).toBe(false);
		await runCommand("");
		expect(notices().at(-1)).toContain("No active goal");
		await __resetGoalStore();
		const desk = await store();
		expect(desk.listGoalsByOwner("sess1", ["active"]).map((g) => g.workstream)).toEqual(["api"]);
	});

	it("says the stored goal is still open when the achieved status or a clear cannot be written", async () => {
		const done = setup({ reply: async () => response(verdicts(["c1", "pass", "ok"])) });
		await done.runCommand("--workstream api finish");
		const desk = await store();
		const spy = vi.spyOn(desk, "saveCheck").mockImplementation(() => {
			throw new Error("disk full");
		});
		await done.settle();
		expect(done.notices().at(-1)).toBe(
			"Goal achieved: finish. The goal store failed, the stored goal is still open: disk full",
		);

		await done.runCommand("--workstream web next");
		await done.runCommand("off");
		expect(done.notices().at(-1)).toBe(
			"Goal store failed, the stored goal of workstream web is still open: disk full",
		);
		spy.mockRestore();
		expect(desk.listGoalsByOwner("sess1", ["active"]).map((g) => g.workstream)).toEqual(["web", "api"]);
	});

	it("sends no continuation when the check cannot be saved, and continues at the next check", async () => {
		const { runCommand, settle, notices, pi } = setup();
		await runCommand("--workstream api finish");
		const desk = await store();
		const spy = vi.spyOn(desk, "saveCheck").mockImplementationOnce(() => {
			throw new Error("disk full");
		});
		await settle();
		spy.mockRestore();
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(notices().at(-1)).toBe("Goal check not saved, the goal store failed: disk full");
		expect(desk.listGoalsByOwner("sess1", ["active"])[0].continuations).toBe(0);
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(notices().at(-1)).toContain("Goal not met (1/3)");
	});

	it("clears an exhausted goal of an older version with /goal off after a reload", async () => {
		const { runCommand, lifecycle, notices } = setup();
		await runCommand("--max 1 --workstream api finish");
		const desk = await store();
		// No check writes exhausted now; an older version did.
		desk.updateGoal(desk.listGoalsByOwner("sess1", ["active"])[0].id, { status: "exhausted" });
		expect(desk.listGoalsByOwner("sess1", ["exhausted"]).map((g) => g.workstream)).toEqual(["api"]);
		await lifecycle("session_start");
		await runCommand("off");
		expect(notices().at(-1)).toBe("Goal cleared (workstream api)");
		expect(desk.listGoalsByOwner("sess1", ["active", "blocked", "exhausted"])).toEqual([]);
		// Another session's goal is never cleared by it.
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("--workstream web theirs");
		await runCommand("off");
		expect(notices().at(-1)).toBe("Goal cleared");
		expect(desk.listGoalsByOwner("sess2", ["active"]).map((g) => g.workstream)).toEqual(["web"]);
	});

	it("loads the newest of several open goals and names the others", async () => {
		const { lifecycle, notices } = setup();
		const desk = await store();
		for (const [workstream, title] of [
			["a", "first"],
			["b", "second"],
			["c", "third"],
		]) {
			const criteria = [{ id: "c1", text: title, kind: "judgment" as const }];
			desk.createGoal({ workstream, title, criteria, ownerSession: "sess1", maxTurns: 3 });
		}
		await lifecycle("session_start");
		expect(notices().slice(-2)).toEqual([
			// A row stored with no cost limit keeps none: a goal keeps the limits it was set with.
			"Goal restored: Goal (0/3 continuations, no cost limit, workstream c): third",
			"This session also owns open goals that are not loaded, on workstreams: b, a. Run /goal resume <workstream> to work on one of them; that clears the loaded goal.",
		]);
	});

	it("checks that the stored criteria are readable before a resume takes the goal", async () => {
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		const desk = await store();
		const { DatabaseSync } = await import("node:sqlite");
		const raw = new DatabaseSync(desk.path);
		raw.exec("UPDATE goals SET criteria = 'not json'");
		raw.close();
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("resume api");
		expect(other.notices().at(-1)).toBe(
			'Goal resume failed: the stored criteria of workstream "api" are not readable',
		);
		expect(desk.listGoalsByOwner("sess1", ["active"]).map((g) => g.workstream)).toEqual(["api"]);
	});

	it("names the goal that a resume clears", async () => {
		const owner = setup();
		await owner.runCommand("--workstream api finish");
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("--workstream web own goal");
		await other.runCommand("resume api");
		expect(other.notices().at(-1)).toBe(
			"Goal resumed: Goal (0/3 continuations, cost $0.00/$1.00, workstream api): finish The previous goal of this session is cleared (workstream web): own goal",
		);
		const desk = await store();
		expect(desk.listGoalsByOwner("sess2", ["cleared"]).map((g) => g.workstream)).toEqual(["web"]);
	});

	it("skips a check when the store cannot be read mid-session, and checks again later", async () => {
		const { runCommand, settle, notices, pi, completeSimple } = setup();
		await runCommand("--workstream api finish");
		const desk = await store();
		const spy = vi.spyOn(desk, "getGoal").mockImplementationOnce(() => {
			throw new Error("disk I/O error");
		});
		await settle();
		spy.mockRestore();
		expect(completeSimple).not.toHaveBeenCalled();
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(notices().at(-1)).toBe(
			"Goal check skipped, the goal store could not be read: disk I/O error. No continuation is sent.",
		);
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(desk.listGoalsByOwner("sess1", ["active"])[0].continuations).toBe(1);
	});

	it("gives one notice and loads or resumes nothing when the store does not open", async () => {
		const { __resetGoalStore } = await import("./store.js");
		const blocker = join(process.env.HOME!, "not-a-dir");
		writeFileSync(blocker, "x");
		await __resetGoalStore(join(blocker, "desk.db"));
		const { runCommand, notices, lifecycle } = setup();
		await lifecycle("session_start");
		expect(notices()).toHaveLength(1);
		expect(notices()[0]).toMatch(/^Goal store failed: /);
		await runCommand("resume api");
		expect(notices()).toHaveLength(2);
		expect(notices()[1]).toMatch(/^Goal store failed: /);
		await runCommand("");
		expect(notices().at(-1)).toMatch(/^No active goal\./);
		await __resetGoalStore();
	});

	it("refuses a resume when the host gives no session id", async () => {
		const { runCommand, notices } = setup({ sessionId: "" });
		await runCommand("resume api");
		expect(notices().at(-1)).toBe("Goal resume failed: this Pi host gives no session id.");
	});

	it("keeps the goal in memory when the store fails", async () => {
		const { __resetGoalStore } = await import("./store.js");
		const blocker = join(process.env.HOME!, "not-a-dir");
		writeFileSync(blocker, "x");
		await __resetGoalStore(join(blocker, "desk.db"));
		const { runCommand, settle, notices, pi } = setup();
		await runCommand("finish");
		expect(notices().at(-2)).toContain("Goal store failed, the goal is kept in this session only");
		expect(notices().at(-1)).toBe(
			"Goal set (max 3 continuations, max cost $1.00, workstream test-cwd/finish): finish",
		);
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(notices().at(-1)).toContain("Goal not met (1/3)");
		await runCommand("off");
		expect(notices().at(-1)).toBe("Goal cleared");
		await __resetGoalStore();
	});
});

describe("mono-goal autonomy limits", () => {
	const store = async () => (await import("./store.js")).goalStore();
	// Entry times after the goal was set, one second apart, so the cutoff is exact.
	let tick = Date.now() + 60_000;
	const later = () => {
		tick += 1000;
		return new Date(tick).toISOString();
	};
	const cost = (total: number) => ({ cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } });
	const costed = (total: number) => ({
		...assistantEntry("Done: tests pass"),
		timestamp: later(),
		message: { role: "assistant", content: [{ type: "text", text: "Done: tests pass" }], usage: cost(total) },
	});

	it("stops by default at the third check: the criterion failed after 2 continuations that named it", async () => {
		const { runCommand, settle, pi, notices } = setup();
		await runCommand("make tests pass");
		await settle();
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(2);
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(2);
		await expectStopNotice(
			notices().at(-1),
			"attempt limit reached: c1 still fails after 2 continuations that named it (also: no progress)",
			"c1 (fail): missing tests",
		);
		const desk = await store();
		expect(desk.listGoalsByOwner("sess1", ["blocked"])[0]).toMatchObject({
			continuations: 2,
			attempts: { c1: 2 },
			staleRuns: 2,
			lastFailed: ["c1"],
		});
		expect(desk.getWorkstream("test-cwd/make-tests-pass").status).toBe("blocked");
	});

	it("stops on no progress, and a smaller failed set resets the count", async () => {
		const replies = [
			verdicts(["c1", "fail", "a"], ["c2", "fail", "b"], ["c3", "pass", "ok"]),
			verdicts(["c1", "pass", "ok"], ["c2", "fail", "b"], ["c3", "pass", "ok"]),
			verdicts(["c1", "pass", "ok"], ["c2", "unknown", "b"], ["c3", "pass", "ok"]),
			verdicts(["c1", "pass", "ok"], ["c2", "unknown", "b"], ["c3", "pass", "ok"]),
		];
		let call = 0;
		const { runCommand, settle, notices } = setup({ reply: async () => response(replies[call++]) });
		await runCommand("--max-attempts 10 --max 10 ship | one | two | three");
		await settle();
		await settle();
		const desk = await store();
		expect(desk.listGoalsByOwner("sess1", ["active"])[0]).toMatchObject({ staleRuns: 0, lastFailed: ["c2"] });
		await settle();
		expect(notices().at(-1)).toBe("Goal not met (3/10): c2 (unknown): b");
		await settle();
		await expectStopNotice(
			notices().at(-1),
			"no progress: the failed criteria did not get fewer in 2 checks",
			"c2 (unknown): b",
		);
	});

	it("reads the attempt and stale limits from the config, and the flags override them", async () => {
		writeConfig({ judgeModel: "judge/j", maxAttemptsPerCriterion: 4, maxStaleRuns: 5, maxCostUsd: 3 });
		const { runCommand, notices } = setup();
		await runCommand("--workstream a from config");
		expect(notices().at(-1)).toBe("Goal set (max 3 continuations, max cost $3.00, workstream a): from config");
		await runCommand("--workstream b --max-attempts 1 --max-stale 1 --max-cost 0.25 from flags");
		expect(notices().at(-1)).toBe("Goal set (max 3 continuations, max cost $0.25, workstream b): from flags");
		const desk = await store();
		// The second goal clears the first; its row keeps the limits.
		// Find each row by workstream: both rows can share one updated_at, so list order is not fixed.
		const rows = desk.listGoalsByOwner("sess1", ["active", "cleared"]);
		const b = rows.find((row) => row.workstream === "b");
		const a = rows.find((row) => row.workstream !== "b");
		expect(rows).toHaveLength(2);
		expect(a).toMatchObject({ maxAttempts: 4, maxStaleRuns: 5, maxCostUsd: 3 });
		expect(b).toMatchObject({ maxAttempts: 1, maxStaleRuns: 1, maxCostUsd: 0.25 });
	});

	it("adds the cost of all four sources after the cutoff, never details.*, and stops at the cost limit", async () => {
		const old = { ...costed(100), timestamp: "2020-01-01T00:00:00.000Z" };
		const { runCommand, settle, notices, pi } = setup({ branch: [assistantEntry("before the goal"), old] });
		await runCommand("--max-cost 0.5 --max-attempts 10 --max-stale 10 make tests pass");
		await settle(false, [
			{ type: "usage", id: "u1", timestamp: later(), kind: "goal", usage: cost(0.01) },
			{
				type: "message",
				id: "t1",
				timestamp: later(),
				message: {
					role: "toolResult",
					toolCallId: "x",
					content: [],
					usage: cost(0.02),
					details: { usage: cost(9) },
				},
			},
			{ type: "compaction", id: "k1", timestamp: later(), usage: cost(0.03) },
			{ type: "branch_summary", id: "b1", timestamp: later(), usage: cost(0.04) },
			{ type: "custom_message", id: "m1", timestamp: later(), details: { usage: cost(9), cost: 9 } },
			costed(0.1),
		]);
		expect(notices().at(-1)).toBe("Goal not met (1/3): c1 (fail): missing tests");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(row.costUsed).toBeCloseTo(0.2, 10);
		await runCommand("");
		expect(notices().at(-1)).toContain("cost $0.20/$0.50");
		// Only the new entry is added: 0.2 + 0.35 reaches the limit.
		await settle(false, [costed(0.35)]);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		await expectStopNotice(notices().at(-1), "cost limit reached: $0.55 of $0.50", "c1 (fail): missing tests");
		expect(desk.getGoal(row.id).costUsed).toBeCloseTo(0.55, 10);
	});

	it("keeps the cost and its cutoff across a reload, so no entry is added twice", async () => {
		const { runCommand, settle, lifecycle, notices } = setup();
		await runCommand("--max-cost 1 --max-attempts 10 --max-stale 10 make tests pass");
		await settle(false, [costed(0.3)]);
		await lifecycle("session_shutdown");
		await lifecycle("session_start");
		expect(notices().at(-1)).toContain("cost $0.30/$1.00");
		await settle(false, [costed(0.2)]);
		const desk = await store();
		expect(desk.listGoalsByOwner("sess1", ["active"])[0].costUsed).toBeCloseTo(0.5, 10);
	});

	it("sets the default cost limit of $1 when none is given, and counts the cost", async () => {
		const { runCommand, settle, notices } = setup();
		await runCommand("--max-attempts 10 finish");
		expect(notices().at(-1)).toContain("max cost $1.00");
		await settle(false, [costed(0.25)]);
		await runCommand("");
		expect(notices().at(-1)).toContain("cost $0.25/$1.00");
	});

	it("reports pass, then unknown, then fail as a regression, also after a reload", async () => {
		const replies = [
			verdicts(["c1", "pass", "seen"], ["c2", "fail", "no docs"]),
			verdicts(["c1", "unknown", "not shown"], ["c2", "fail", "no docs"]),
			verdicts(["c1", "fail", "broke"], ["c2", "fail", "no docs"]),
		];
		let call = 0;
		const { runCommand, settle, notices, lifecycle } = setup({ reply: async () => response(replies[call++]) });
		await runCommand("--max 10 --max-attempts 10 --max-stale 10 ship | tests pass | docs written");
		await settle();
		await settle();
		await lifecycle("session_shutdown");
		await lifecycle("session_start");
		await settle();
		expect(notices().at(-1)).toMatch(
			/^Goal blocked, it needs the user: regression: c1 passed before and now fails\. /,
		);
	});

	it("names the regression first when the regression, the cost and the attempts hold at one check", async () => {
		const replies = [
			verdicts(["c1", "pass", "seen"], ["c2", "fail", "no docs"]),
			verdicts(["c1", "fail", "broke"], ["c2", "fail", "no docs"]),
		];
		let call = 0;
		const { runCommand, settle, notices } = setup({ reply: async () => response(replies[call++]) });
		await runCommand("--max-cost 0.1 --max-attempts 1 --max-stale 10 ship | tests pass | docs written");
		await settle(false, [costed(0.01)]);
		await settle(false, [costed(0.2)]);
		expect(notices().at(-1)).toMatch(
			/^Goal blocked, it needs the user: regression: c1 passed before and now fails \(also: cost, attempts\)\. Open: /,
		);
	});

	it("warns at /goal when the config maxCostUsd is not a number above 0", async () => {
		writeConfig({ judgeModel: "judge/j", maxCostUsd: "5" });
		const { runCommand, notices } = setup();
		await runCommand("make tests pass");
		expect(notices()).toContain(
			'mono-goal config: maxCostUsd "5" is not a number above 0, so the default cost limit $1.00 applies.',
		);
		expect(notices().at(-1)).toContain("max cost $1.00");
		// A flag sets the limit: the config value does not apply, so no warning.
		const other = setup({ sessionId: "sess2" });
		await other.runCommand("--max-cost 1 --workstream w2 make tests pass");
		expect(other.notices().some((notice) => notice.startsWith("mono-goal config"))).toBe(false);
	});

	it("names the cost first when cost and attempts hold at one check", async () => {
		const { runCommand, settle, notices } = setup();
		await runCommand("--max-cost 0.1 --max-attempts 1 --max-stale 10 make tests pass");
		await settle(false, [costed(0.01)]);
		await settle(false, [costed(0.2)]);
		await expectStopNotice(
			notices().at(-1),
			"cost limit reached: $0.21 of $0.10 (also: attempts)",
			"c1 (fail): missing tests",
		);
	});

	it("tells how to go on after a cost stop without /desk: --max-cost, not the decision answer", async () => {
		const { runCommand, settle, notices } = setup({ desk: false });
		await runCommand("--max-cost 0.1 --max-attempts 10 --max-stale 10 make tests pass");
		await settle(false, [costed(0.2)]);
		const notice = notices().at(-1) ?? "";
		expect(notice).toMatch(/^Goal blocked, it needs the user: cost limit reached: \$0\.20 of \$0\.10/);
		expect(notice).toContain(
			"A resume keeps the cost used, so the goal stops again at its next check. To go on, set the goal again with --max-cost <usd>. Raise maxCostUsd in the mono-goal config for later goals.",
		);
		expect(notice).not.toContain("answer the decision with");
		expect(notice).not.toContain("/desk");
	});

	it("stops on the cost limit also when the judge call fails", async () => {
		let fail = false;
		const { runCommand, settle, notices } = setup({
			reply: async () =>
				fail
					? response("", { stopReason: "error", errorMessage: "provider down" })
					: response(verdicts(["c1", "fail", "missing tests"])),
		});
		await runCommand("--max-cost 0.1 make tests pass");
		await settle(false, [costed(0.05)]);
		fail = true;
		await settle(false, [costed(0.1)]);
		expect(notices().at(-1)).toMatch(
			/^Goal blocked, it needs the user: cost limit reached: \$0\.15 of \$0\.10\. Open: judge call failed:/,
		);
	});
});

describe("mono-goal continuations through the turn scheduler", () => {
	const fails = () => response(verdicts(["c1", "fail", "missing tests"]));

	it("asks the turn scheduler for the continuation, with the goal source", async () => {
		const { pi, ctx, runCommand, startRun, branch, captured } = setup();
		await runCommand("make tests pass");
		await startRun();
		branch.push(assistantEntry("Done: tests pass"));
		for (const handler of captured.events.get("agent_settled") ?? []) {
			await handler({ type: "agent_settled", aborted: false }, ctx as never);
		}
		const pending = turnScheduler(pi, ctx as never).pending();
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			source: "goal",
			deliverAs: "followUp",
			message: { customType: GOAL_CONTINUE_MESSAGE_TYPE, display: true },
		});
		expect(pi.sendMessage).not.toHaveBeenCalled();
		await flushTurns(pi, ctx);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(vi.mocked(pi.sendMessage).mock.calls[0][1]).toEqual({ triggerTurn: true, deliverAs: "followUp" });
	});

	it("lets a desk turn go before a continuation that a slow judge made, and checks the goal once", async () => {
		let release: (() => void) | undefined;
		const { pi, ctx, runCommand, startRun, branch, captured, completeSimple, notices, settleOnly } = setup({
			reply: () =>
				new Promise((resolve) => {
					release = () => resolve(fails());
				}),
		});
		// mono-desk: another extension, whose turn scheduler hooks run before the goal check.
		const { pi: desk, captured: deskEvents } = createMockPi();
		const deskTurns = turnScheduler(desk, ctx as never);
		await runCommand("make tests pass");
		await startRun();
		branch.push(assistantEntry("Done: tests pass"));
		deskTurns.request({
			source: "desk",
			key: "answer-1",
			message: { customType: "mono-desk-answer", content: "The user answered.", display: true },
		});
		const settled = { type: "agent_settled", aborted: false };
		for (const handler of deskEvents.events.get("agent_settled") ?? []) await handler(settled, ctx as never);
		const goalChecks = Promise.all(
			(captured.events.get("agent_settled") ?? []).map((handler) => handler(settled, ctx as never)),
		);
		// The judge is still out when the scheduler chooses: the desk turn goes.
		await new Promise((resolve) => setTimeout(resolve, SETTLE_DELAY_MS + 20));
		expect(desk.sendMessage).toHaveBeenCalledTimes(1);
		release?.();
		await goalChecks;
		expect(
			turnScheduler(pi, ctx as never)
				.pending()
				.map((req) => req.source),
		).toEqual(["goal"]);
		expect(pi.sendMessage).not.toHaveBeenCalled();

		// The desk run: the waiting continuation still applies, so this run is not checked.
		await startRun();
		branch.push(assistantEntry("Noted the answer."));
		await settleOnly();
		expect(completeSimple).toHaveBeenCalledTimes(1);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		const [message] = vi.mocked(pi.sendMessage).mock.calls[0] as unknown as [Record<string, any>];
		expect(message.customType).toBe(GOAL_CONTINUE_MESSAGE_TYPE);
		expect(notices().filter((line) => line.startsWith("Goal not met"))).toEqual([
			"Goal not met (1/3): c1 (fail): missing tests",
		]);
		// It runs as it was sent: not superseded.
		let replaced: unknown;
		for (const handler of captured.events.get("before_agent_start") ?? []) {
			replaced =
				(await handler({ type: "before_agent_start", messageType: "custom", message }, ctx as never)) ?? replaced;
		}
		expect(
			(replaced as { message?: { details?: { superseded?: boolean } } } | undefined)?.message?.details?.superseded,
		).toBeUndefined();
	});

	it("sends a desk request before a goal continuation that already waits", async () => {
		const { pi, ctx, runCommand, startRun, branch, captured, completeSimple, notices, settleOnly } = setup();
		await runCommand("make tests pass");
		await startRun();
		branch.push(assistantEntry("Done: tests pass"));
		for (const handler of captured.events.get("agent_settled") ?? []) {
			await handler({ type: "agent_settled", aborted: false }, ctx as never);
		}
		expect(
			turnScheduler(pi, ctx as never)
				.pending()
				.map((req) => req.source),
		).toEqual(["goal"]);
		const { pi: desk } = createMockPi();
		turnScheduler(desk, ctx as never).request({
			source: "desk",
			key: "answer-1",
			message: { customType: "mono-desk-answer", content: "The user answered.", display: true },
		});
		await flushTurns(pi, ctx);
		expect(desk.sendMessage).toHaveBeenCalledTimes(1);
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(
			turnScheduler(pi, ctx as never)
				.pending()
				.map((req) => req.source),
		).toEqual(["goal"]);

		// The desk run settles: the goal continuation goes next, and the desk run is not checked.
		await startRun();
		branch.push(assistantEntry("Noted the answer."));
		await settleOnly();
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(completeSimple).toHaveBeenCalledTimes(1);
		expect(notices().filter((line) => line.startsWith("Goal not met"))).toEqual([
			"Goal not met (1/3): c1 (fail): missing tests",
		]);
	});

	it("withdraws a continuation that user input made stale before it ran, and sends one new one", async () => {
		const { pi, ctx, runCommand, startRun, branch, captured, notices } = setup();
		await runCommand("make tests pass");
		const settleNoFlush = async () => {
			await startRun();
			branch.push(assistantEntry("Done: tests pass"));
			for (const handler of captured.events.get("agent_settled") ?? []) {
				await handler({ type: "agent_settled", aborted: false }, ctx as never);
			}
		};
		await settleNoFlush();
		const first = turnScheduler(pi, ctx as never).pending()[0];
		for (const handler of captured.events.get("input") ?? []) {
			await handler({ type: "input", text: "also fix the docs", source: "interactive" }, ctx as never);
		}
		await settleNoFlush();
		const pending = turnScheduler(pi, ctx as never).pending();
		expect(pending).toHaveLength(1);
		expect(pending[0]).not.toBe(first);
		expect(pi.sendMessage).not.toHaveBeenCalled();
		// The stale one gave its count back: the new one is continuation 1 again.
		expect(notices().filter((line) => line.startsWith("Goal not met"))).toEqual([
			"Goal not met (1/3): c1 (fail): missing tests",
			"Goal not met (1/3): c1 (fail): missing tests",
		]);
	});

	it("cancels a waiting continuation at /goal clear and at session end, and withdraws it after an aborted run", async () => {
		const waiting = async () => {
			const session = setup();
			await session.runCommand("make tests pass");
			await session.startRun();
			session.branch.push(assistantEntry("Done: tests pass"));
			for (const handler of session.captured.events.get("agent_settled") ?? []) {
				await handler({ type: "agent_settled", aborted: false }, session.ctx as never);
			}
			expect(turnScheduler(session.pi, session.ctx as never).pending()).toHaveLength(1);
			return session;
		};
		const cleared = await waiting();
		await cleared.runCommand("clear");
		expect(turnScheduler(cleared.pi, cleared.ctx as never).pending()).toHaveLength(0);

		const ended = await waiting();
		await ended.lifecycle("session_shutdown");
		expect(turnScheduler(ended.pi, ended.ctx as never).pending()).toHaveLength(0);

		const aborted = await waiting();
		await aborted.startRun();
		await aborted.settleOnly(true);
		expect(turnScheduler(aborted.pi, aborted.ctx as never).pending()).toHaveLength(0);
		expect(aborted.pi.sendMessage).not.toHaveBeenCalled();
	});
});
