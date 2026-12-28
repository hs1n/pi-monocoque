import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import goalExtension, { clampReason, GOAL_COMMAND, GOAL_CONTINUE_MESSAGE_TYPE, JUDGE_TIMEOUT_MS } from "./index.js";

const model = { provider: "test", id: "m" } as never;
const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");

function assistantEntry(text: string) {
	return {
		type: "message",
		id: "e1",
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

function setup(options: { reply?: (...args: any[]) => Promise<unknown>; branch?: unknown[] } = {}) {
	const { pi, captured } = createMockPi();
	goalExtension(pi);
	const completeSimple = vi.fn(
		options.reply ?? (async () => response('{"achieved": false, "reason": "missing tests"}')),
	);
	const ctx = createMockCtx({
		hasUI: true,
		mode: "tui",
		model,
		sessionId: "sess1",
		branch: (options.branch ?? [assistantEntry("Done: tests pass")]) as never,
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
	const settle = async (aborted = false) => {
		for (const handler of captured.events.get("agent_settled") ?? []) {
			await handler({ type: "agent_settled", aborted }, ctx as never);
		}
	};
	const notices = () => ctx.ui.notify.mock.calls.map((call: unknown[]) => call[0] as string);
	return { pi, captured, ctx, completeSimple, runCommand, settle, notices };
}

beforeEach(() => {
	rmSync(CONFIG_PATH, { force: true });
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
		expect(captured.events.get("before_agent_start")).toHaveLength(1);
		expect(captured.events.get("session_start")).toHaveLength(1);
		expect(captured.events.get("session_shutdown")).toHaveLength(1);
	});

	it("sets, shows and clears a goal", async () => {
		const { runCommand, notices } = setup();
		await runCommand("");
		expect(notices().at(-1)).toContain("No active goal");
		await runCommand("finish the migration");
		expect(notices().at(-1)).toBe("Goal set (max 3 continuations): finish the migration");
		await runCommand("");
		expect(notices().at(-1)).toBe("Goal (0/3 continuations): finish the migration");
		await runCommand("off");
		expect(notices().at(-1)).toBe("Goal cleared");
	});

	it("reads maxTurns from the config file and lets --max override it", async () => {
		mkdirSync(dirname(CONFIG_PATH), { recursive: true });
		writeFileSync(CONFIG_PATH, JSON.stringify({ maxTurns: 5 }), "utf-8");
		const { runCommand, notices } = setup();
		await runCommand("from config");
		expect(notices().at(-1)).toBe("Goal set (max 5 continuations): from config");
		await runCommand("--max 2 from flag");
		expect(notices().at(-1)).toBe("Goal set (max 2 continuations): from flag");
	});

	it("keeps the goal without checking when a settled event is aborted", async () => {
		const { runCommand, settle, completeSimple, pi, notices } = setup();
		await runCommand("finish");
		await settle(true);
		expect(completeSimple).not.toHaveBeenCalled();
		expect(pi.sendMessage).not.toHaveBeenCalled();
		await runCommand("");
		expect(notices().at(-1)).toBe("Goal (0/3 continuations): finish");
	});

	it("clears the goal and stops checking when it is achieved", async () => {
		const { runCommand, settle, completeSimple, pi, notices } = setup({
			reply: async () => response('{"achieved": true, "reason": "tests pass"}'),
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

	it("continues an unmet goal up to 3 continuations then stops as exhausted", async () => {
		const { runCommand, settle, completeSimple, pi, notices } = setup();
		await runCommand("make tests pass");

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
			expect(notices().at(-1)).toBe(`Goal not met (${expected}/3): missing tests`);
		}

		await settle();
		expect(notices().at(-1)).toBe("Goal not met after 3 continuations: missing tests");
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

		it("gives its count back when defused, so the goal is not exhausted by it", async () => {
			const { runCommand, settle, pi, captured, notices } = setup();
			await runCommand("--max 2 make tests pass");
			await settle(); // continuation A, counted 1/2, then deferred by Pi
			const late = lastSent(pi);
			await input(captured, "interactive");
			await settle(); // continuation B, counted 2/2
			await settle(); // B ran and the goal is still not met
			expect(notices().at(-1)).toContain("Goal not met after 2 continuations");

			const replaced = await beforeStart(captured, { messageType: "custom", message: late });
			expect(replaced?.message?.content).toContain("no longer applies");
			await runCommand("");
			expect(notices().at(-1)).toBe("Goal (1/2 continuations): make tests pass");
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
			reply: async () => response(JSON.stringify({ achieved: false, reason: "a\nb" })),
		});
		await runCommand("ship it");
		await settle();
		const [message] = vi.mocked(pi.sendMessage).mock.calls.at(-1) as unknown as [{ content: string }];
		expect(message.content).toContain("Reason: a b\n");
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
				response(
					achieved ? '{"achieved": true, "reason": "done"}' : '{"achieved": false, "reason": "one more step"}',
				),
		});
		await runCommand("--max 1 finish it");
		await settle();
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(notices().at(-1)).toBe("Goal not met (1/1): one more step");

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
				return response('{"achieved": true, "reason": "done"}');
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
		const { runCommand, settle, pi, notices } = setup({
			reply: (_model, _context, options) => {
				signal = (options as { signal?: AbortSignal }).signal;
				return new Promise((resolve) => {
					resolveCall = resolve;
				});
			},
		});
		await runCommand("finish");
		const pending = settle();
		await runCommand("off");
		expect(signal?.aborted).toBe(true);
		resolveCall?.(response('{"achieved": false, "reason": "missing"}'));
		await pending;
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(notices()).toContain("Goal cleared");
		expect(notices().some((line) => line.includes("Goal not met"))).toBe(false);
	});

	it("drops an old goal's result when the goal is replaced mid-call", async () => {
		let resolveCall: ((value: unknown) => void) | undefined;
		let signal: AbortSignal | undefined;
		let calls = 0;
		const { runCommand, settle, completeSimple, pi } = setup({
			reply: (_model, _context, options) => {
				calls += 1;
				signal = (options as { signal?: AbortSignal }).signal;
				if (calls === 1) {
					return new Promise((resolve) => {
						resolveCall = resolve;
					});
				}
				return Promise.resolve(response('{"achieved": false, "reason": "still missing"}'));
			},
		});
		await runCommand("old goal");
		const pending = settle();
		await runCommand("new goal");
		expect(signal?.aborted).toBe(true);
		resolveCall?.(response('{"achieved": false, "reason": "old missing"}'));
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
		const { runCommand, settle, completeSimple, pi } = setup({
			reply: () =>
				new Promise((resolve) => {
					resolveCall = resolve;
				}),
		});
		await runCommand("finish");
		const first = settle();
		await settle();
		expect(completeSimple).toHaveBeenCalledTimes(1);
		resolveCall?.(response('{"achieved": true, "reason": "done"}'));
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
		const { runCommand, settle, completeSimple, notices } = setup({ branch: [assistantEntry("")] });
		await runCommand("finish");
		await settle();
		expect(completeSimple).not.toHaveBeenCalled();
		expect(notices().at(-1)).toBe("Goal set (max 3 continuations): finish");
	});

	it("resets the goal on session_start and session_shutdown", async () => {
		const { captured, ctx, runCommand, notices } = setup();
		await runCommand("finish");
		for (const handler of captured.events.get("session_start") ?? []) {
			await handler({ type: "session_start", reason: "new" }, ctx as never);
		}
		await runCommand("");
		expect(notices().at(-1)).toContain("No active goal");

		await runCommand("finish again");
		for (const handler of captured.events.get("session_shutdown") ?? []) {
			await handler({ type: "session_shutdown", reason: "quit" }, ctx as never);
		}
		await runCommand("");
		expect(notices().at(-1)).toContain("No active goal");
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
				response('{"achieved": true, "reason": "done"}', {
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
