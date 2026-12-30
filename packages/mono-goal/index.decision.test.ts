import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LIMITS, OPEN_LIMITS, UNDO_MS } from "@hs1n/mono-desk-store";
import { INPUT_HOLD_MS, SETTLE_DELAY_MS, turnScheduler } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import goalExtension, {
	DECISION_CHANGE,
	DECISION_CONTINUE,
	DECISION_POLL_MS,
	DECISION_STOP,
	decisionContext,
	GOAL_COMMAND,
	GOAL_CONTINUE_MESSAGE_TYPE,
	GOAL_DECISION_MESSAGE_TYPE,
} from "./index.js";

const realSetTimeout = globalThis.setTimeout;
/** Let the turn scheduler send a waiting turn, as it does soon after a settled run. */
async function flushTurns(pi: unknown, ctx: unknown): Promise<void> {
	const scheduler = turnScheduler(pi as never, ctx as never);
	if (scheduler.pending().length === 0) return;
	if (globalThis.setTimeout !== realSetTimeout) await tick(SETTLE_DELAY_MS);
	else await new Promise((resolve) => realSetTimeout(resolve, SETTLE_DELAY_MS + 20));
}
const model = { provider: "test", id: "m" } as never;
const judgeModel = { provider: "judge", id: "j" } as never;
const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");
/** The /desk command as mono-desk registers it. */
const DESK_COMMAND = { name: "desk", source: "extension", sourceInfo: {} } as never;
const WS = "test-cwd/make-tests-pass";

let entryCount = 0;
function assistantEntry(text: string) {
	entryCount += 1;
	return {
		type: "message",
		id: `d${entryCount}`,
		timestamp: new Date().toISOString(),
		message: { role: "assistant", content: [{ type: "text", text }], timestamp: Date.now() },
	};
}

/** The judge's verdict on c1 for the next checks. */
let judged: "fail" | "pass" = "fail";
const reply = async () => ({
	role: "assistant",
	content: [
		{
			type: "text",
			text: JSON.stringify({
				verdicts: [{ id: "c1", verdict: judged, reason: judged === "pass" ? "seen" : "missing tests" }],
			}),
		},
	],
	stopReason: "stop",
});

let costTick = 0;
/** An assistant entry that cost `total` dollars, after the goal was set. */
function costed(total: number) {
	costTick += 1;
	return {
		...assistantEntry("Done: tests pass"),
		timestamp: new Date(Date.now() + 60_000 + costTick * 1000).toISOString(),
		message: {
			role: "assistant",
			content: [{ type: "text", text: "Done: tests pass" }],
			usage: { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } },
		},
	};
}

function setup(sessionId = "sess1") {
	const { pi, captured } = createMockPi({ getCommands: vi.fn(() => [DESK_COMMAND]) });
	goalExtension(pi);
	const branch: unknown[] = [assistantEntry("before the goal")];
	const ctx = createMockCtx({
		hasUI: true,
		mode: "tui",
		model,
		models: [model, judgeModel],
		sessionId,
		branch: branch as never,
	}) as never as { ui: { notify: ReturnType<typeof vi.fn> }; modelRegistry: object };
	Object.defineProperty(ctx.modelRegistry, "runtime", {
		value: { completeSimple: vi.fn(reply) },
		configurable: true,
	});
	sessions.push({ pi, ctx });
	const run = async (args: string) => {
		await captured.commands.get(GOAL_COMMAND)?.handler(args, ctx as never);
	};
	const settle = async (entry: unknown = assistantEntry("Done: tests pass")) => {
		for (const handler of captured.events.get("before_agent_start") ?? []) {
			await handler({ type: "before_agent_start", messageType: "user", prompt: "go" }, ctx as never);
		}
		branch.push(entry);
		for (const handler of captured.events.get("agent_settled") ?? []) {
			await handler({ type: "agent_settled", aborted: false }, ctx as never);
		}
		await flushTurns(pi, ctx);
	};
	const lifecycle = async (name: "session_start" | "session_shutdown") => {
		for (const handler of captured.events.get(name) ?? []) {
			await handler({ type: name, reason: name === "session_start" ? "resume" : "quit" }, ctx as never);
		}
	};
	const notices = () => ctx.ui.notify.mock.calls.map((call: unknown[]) => call[0] as string);
	const sent = () =>
		vi.mocked(pi.sendMessage).mock.calls as unknown as Array<[Record<string, any>, Record<string, unknown>]>;
	const beforeStart = async (event: Record<string, unknown>) => {
		let result: unknown;
		for (const handler of captured.events.get("before_agent_start") ?? []) {
			result = (await handler({ type: "before_agent_start", ...event }, ctx as never)) ?? result;
		}
		return result as { message?: Record<string, any> } | undefined;
	};
	const input = async () => {
		for (const handler of captured.events.get("input") ?? []) {
			await handler({ type: "input", text: "hi", source: "interactive" }, ctx as never);
		}
		// The faked clock does not move by itself: past the hold of the turn scheduler after an input.
		vi.setSystemTime(Date.now() + INPUT_HOLD_MS);
	};
	return { pi, run, settle, lifecycle, notices, sent, beforeStart, input };
}

const store = async () => (await import("./store.js")).goalStore();

/** A goal that the continuation limit stopped: `--max 1`, then two checks that fail. */
async function stopped(session = setup()) {
	await session.run("--max 1 make tests pass");
	await session.settle();
	await session.settle();
	const desk = await store();
	const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
	return { ...session, desk, row };
}

/** A goal stopped by the attempts and the continuation limit, with the continuation that Pi delivers late. */
async function stoppedWithLate() {
	const session = setup();
	await session.run("--max 2 --max-stale 10 make tests pass");
	await session.settle(); // continuation A, then deferred by Pi
	const [late] = session.sent().at(-1) ?? [];
	await session.input();
	await session.settle(); // continuation B, 2/2
	await session.settle(); // the limits stop the goal
	const desk = await store();
	const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
	return { ...session, desk, row, late };
}

/** Let the poll run past the undo window of an answer given now. */
const pastUndo = () => tick(UNDO_MS + DECISION_POLL_MS);

/** The sessions of this test, so a poll tick can let the turn scheduler send. */
let sessions: Array<{ pi: unknown; ctx: unknown }> = [];
/** Advance the faked clock and intervals, then let the turn scheduler send a waiting turn. */
async function tick(ms: number): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
	for (const session of sessions) await flushTurns(session.pi, session.ctx);
}

beforeEach(async () => {
	judged = "fail";
	sessions = [];
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify({ judgeModel: "judge/j" }), "utf-8");
	// The store opens before the clock is faked.
	await store();
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(CONFIG_PATH, { force: true });
});

describe("mono-goal desk decision at a stop", () => {
	it("opens one decision that names the goal, the limit, the cost and the open criteria", async () => {
		const { desk, row, notices, run } = await stopped();
		expect(row.decisionId).toBeTypeOf("number");
		const decision = desk.getDecision(row.decisionId ?? 0);
		expect(decision).toMatchObject({
			status: "open",
			question: "Goal stopped: make tests pass",
			options: [DECISION_CONTINUE, DECISION_CHANGE, DECISION_STOP],
			source: "pi:sess1",
			workstream: WS,
		});
		expect(decision.recommended).toBeUndefined();
		expect(decision.context).toMatch(/^Stopped by: continuation limit reached: 1 of 1\n/);
		expect(decision.context).toContain("\nCost used: $0.00 of $1.00\n");
		expect(decision.context).toContain("\nContinuations: 1 of 1\n");
		expect(decision.context).toContain(`\nWorkstream: ${WS}\n`);
		expect(decision.context).toContain("\n- c1 (fail): missing tests\n  Criterion: make tests pass");
		expect(notices().at(-1)).toContain("Goal blocked, it needs the user: continuation limit reached");
		await run("");
		expect(notices().at(-1)).toContain(`waiting on desk decision #${decision.id}, it needs the user`);
	});

	it("keeps the context within the store limit: every reason first, regressions first, then the details", () => {
		const criteria = Array.from({ length: 12 }, (_, i) => ({
			id: `c${i + 1}`,
			text: `criterion ${i + 1} ${"t".repeat(300)}`,
			kind: "command" as const,
			command: "npm test",
		}));
		const open = criteria.map((criterion, i) => ({
			id: criterion.id,
			verdict: "fail" as const,
			reason: `reason ${i + 1} ${"r".repeat(150)}`,
			exitCode: 1,
			outputTail: "line\n".repeat(2000),
			...(i === 11 ? { regression: true as const } : {}),
		}));
		const goal = { continuations: 3, maxTurns: 3, costUsed: 0.5, maxCostUsd: 0.4, workstream: "ws", criteria };
		const text = decisionContext(goal, "cost limit reached: $0.50 of $0.40", open);
		expect(text.length).toBeLessThanOrEqual(LIMITS.context);
		expect(text.startsWith("Stopped by: cost limit reached: $0.50 of $0.40\nCost used: $0.50 of $0.40\n")).toBe(true);
		// Each criterion keeps its reason; the regression comes first.
		for (const verdict of open) expect(text).toContain(`(${verdict.regression ? "regression" : "fail"}): reason `);
		expect(text.indexOf("- c12 (regression)")).toBeLessThan(text.indexOf("- c1 (fail)"));
		expect(text).toContain("  Criterion: criterion 12");
		expect(text).toContain("  Exit code: 1");
		expect(text).not.toContain("not shown");

		const many = Array.from({ length: 60 }, (_, i) => ({ ...open[0], id: `c${i + 1}` }));
		const cut = decisionContext({ ...goal, criteria: [] }, "attempt limit reached", many);
		expect(cut.length).toBeLessThanOrEqual(LIMITS.context);
		expect(cut).toMatch(/\n\[\d+ more criteria not shown\]$/);
	});

	it("cuts a long title in the question to the store limit", async () => {
		const title = `make ${"x".repeat(LIMITS.question)}`;
		const session = setup();
		await session.run(`--max 1 --workstream long ${title}`);
		await session.settle();
		await session.settle();
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
		const question = desk.getDecision(row.decisionId ?? 0).question;
		expect(question.length).toBe(LIMITS.question);
		expect(question.startsWith("Goal stopped: make xxx")).toBe(true);
		expect(question.endsWith("…")).toBe(true);
	});

	it("names the decision in the blocked notice", async () => {
		const { row, notices } = await stopped();
		expect(notices()).toContain(
			`Goal blocked, it needs the user: continuation limit reached: 1 of 1. Open: c1 (fail): missing tests. Waiting on desk decision #${row.decisionId}; answer it with /desk.`,
		);
	});

	it("withdraws the decision at a resume: an old card never applies, and the next stop opens a fresh one", async () => {
		const { desk, row, run, settle, sent } = await stopped();
		const old = row.decisionId ?? 0;
		await run(`resume ${WS}`);
		expect(desk.getGoal(row.id).status).toBe("active");
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(desk.getDecision(old)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
		expect(() => desk.answerDecision(old, DECISION_CONTINUE, "user")).toThrow();
		await settle(costed(0.4));
		const again = desk.getGoal(row.id);
		expect(again.status).toBe("blocked");
		expect(again.decisionId).toBeTypeOf("number");
		expect(again.decisionId).not.toBe(old);
		const fresh = desk.getDecision(again.decisionId ?? 0);
		expect(fresh.status).toBe("open");
		expect(fresh.context).toContain("Cost used: $0.40");
		expect(desk.getDecision(old).context).not.toContain("$0.40");
		const count = sent().length;
		await pastUndo();
		expect(sent()).toHaveLength(count);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: fresh.id });
	});

	it("continues with a new budget after the undo window", async () => {
		// Default limits: the attempts stop the goal at the third check, with a cost used.
		const session = setup();
		await session.run("make tests pass");
		await session.settle(costed(0.25));
		await session.settle(costed(0.25));
		await session.settle(costed(0.25));
		const { sent, notices, settle } = session;
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["blocked"]);
		expect(row).toMatchObject({ continuations: 2, attempts: { c1: 2 }, staleRuns: 2, lastFailed: ["c1"] });
		expect(row.costUsed).toBeGreaterThan(0);
		const id = row.decisionId ?? 0;
		const before = sent().length;
		desk.answerDecision(id, DECISION_CONTINUE, "user");
		await tick(DECISION_POLL_MS);
		// Still in the undo window: nothing happens.
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(desk.getDecision(id).deliveredAt).toBeUndefined();
		await pastUndo();
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
		const after = desk.getGoal(row.id);
		expect(after).toMatchObject({
			status: "active",
			continuations: 1,
			attempts: { c1: 1 },
			staleRuns: 0,
			costUsed: 0,
		});
		expect(after.lastFailed).toBeUndefined();
		expect(after.decisionId).toBeUndefined();
		expect(after.blockedReason).toBeUndefined();
		expect(desk.getWorkstream("test-cwd/make-tests-pass").status).toBe("active");
		expect(notices().at(-1)).toBe(`Goal continues with a new budget (desk decision #${id}): make tests pass`);
		expect(sent()).toHaveLength(before + 1);
		const [message, options] = sent().at(-1) ?? [];
		expect(message?.customType).toBe(GOAL_CONTINUE_MESSAGE_TYPE);
		expect(message?.content).toContain("The user chose to continue the goal with a new budget.");
		expect(message?.content).toContain("c1 (fail): make tests pass");
		expect(options).toEqual({ triggerTurn: true, deliverAs: "followUp" });

		// The new budget holds: the next failed check continues, it does not stop.
		await settle();
		expect(sent()).toHaveLength(before + 2);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", continuations: 2 });
	});

	it("withdraws the old decision when a new goal replaces the stopped one", async () => {
		const { desk, row, run } = await stopped();
		await run("--max 1 make tests pass");
		expect(desk.getGoal(row.id).status).toBe("cleared");
		expect(desk.getDecision(row.decisionId ?? 0)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
	});

	it("withdraws the decision when the goal is achieved after a resume", async () => {
		const { desk, row, run, settle } = await stopped();
		await run(`resume ${WS}`);
		judged = "pass";
		await settle();
		expect(desk.getGoal(row.id).status).toBe("achieved");
		expect(desk.getDecision(row.decisionId ?? 0)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
	});

	it("opens no decision for a block for the user after a resume", async () => {
		const { desk, row, run, settle, notices } = await stopped();
		// The judge model is taken with the goal, so a config change would not block it: change the stored one.
		desk.updateGoal(row.id, { judgeModel: "judge/missing" }, "sess1");
		await run(`resume ${WS}`);
		await settle();
		expect(notices().at(-1)).toContain("the judge model is not available");
		expect(notices().at(-1)).not.toContain("Waiting on desk decision");
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(desk.listDecisions()).toHaveLength(0);
	});

	it("clears the goal on Stop", async () => {
		const { desk, row, notices, run } = await stopped();
		desk.answerDecision(row.decisionId ?? 0, DECISION_STOP, "user");
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("cleared");
		expect(notices().at(-1)).toBe(`Goal stopped by desk decision #${row.decisionId}: make tests pass`);
		await run("");
		expect(notices().at(-1)).toContain("No active goal");
	});

	it("keeps the goal blocked on Change and tells the agent without a turn", async () => {
		const { desk, row, notices, sent } = await stopped();
		desk.answerDecision(row.decisionId ?? 0, DECISION_CHANGE, "user");
		await pastUndo();
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked" });
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(notices().at(-1)).toMatch(/^Goal stays blocked: the user wants to change the criteria /);
		expect(notices().at(-1)).toContain(`(desk decision #${row.decisionId})`);
		expect(notices().at(-1)).toContain("Set the goal again with /goal");
		const [message, options] = sent().at(-1) ?? [];
		expect(message?.customType).toBe(GOAL_DECISION_MESSAGE_TYPE);
		expect(options).toEqual({ triggerTurn: false });
	});

	it("reads a typed answer as Change and quotes it", async () => {
		const { desk, row, notices, sent } = await stopped();
		desk.answerDecision(row.decisionId ?? 0, "  use the new\nAPI  ", "user");
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(notices().at(-1)).toContain(`(desk decision #${row.decisionId}): "use the new API". Set the goal again`);
		expect(sent().at(-1)?.[0].content).toContain('change the criteria: "use the new API"');
	});

	it("honours an undo in the window", async () => {
		const { desk, row } = await stopped();
		const id = row.decisionId ?? 0;
		desk.answerDecision(id, DECISION_STOP, "user");
		await tick(DECISION_POLL_MS);
		desk.reopenDecision(id);
		await pastUndo();
		expect(desk.getDecision(id).status).toBe("open");
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: id });
	});

	it("stays blocked with a notice when the decision is withdrawn", async () => {
		const { desk, row, notices } = await stopped();
		const id = row.decisionId ?? 0;
		desk.withdrawDecision(id, "user");
		await pastUndo();
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(notices().at(-1)).toContain(`Goal stays blocked: its desk decision #${id} was withdrawn.`);
		expect(notices().at(-1)).toContain(`/goal resume ${WS}`);
		// The notice comes once: the poll stops.
		const count = notices().length;
		await tick(DECISION_POLL_MS * 3);
		expect(notices()).toHaveLength(count);
	});

	it("stays blocked with a notice when the decision is gone", async () => {
		const { desk, row, notices } = await stopped();
		desk.saveCheck(row.id, "sess1", [], { decisionId: 9999 });
		await tick(DECISION_POLL_MS * 2);
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(notices().at(-1)).toContain("Goal stays blocked: its desk decision #9999 is gone.");
		expect(notices().at(-1)).toContain(`/goal resume ${WS}`);
	});

	it("gives a notice and stays blocked when the store refuses the decision", async () => {
		const desk = await store();
		for (let i = 0; i < OPEN_LIMITS.perSource; i++) desk.addDecision({ question: `q${i}`, source: "pi:sess1" });
		const { row, notices } = await stopped();
		expect(row.status).toBe("blocked");
		expect(row.decisionId).toBeUndefined();
		expect(notices().at(-1)).toMatch(
			/^Goal stays blocked, mono-goal could not open a desk decision: this source already has 20 open/,
		);
	});

	it("does not act when another session owns the goal", async () => {
		const { desk, row, notices } = await stopped();
		const id = row.decisionId ?? 0;
		desk.answerDecision(id, DECISION_STOP, "user");
		const other = setup("sess2");
		await other.run(`resume ${WS}`);
		await pastUndo();
		// The resume of the other session took the decision off the goal; this session did not act on it.
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", ownerSession: "sess2" });
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(notices().at(-1)).toBe(`Goal moved to another session (workstream ${WS}). This session stops its checks.`);
	});

	it("acts on an answer given while the session did not run, after session_start", async () => {
		const first = await stopped();
		const id = first.row.decisionId ?? 0;
		await first.lifecycle("session_shutdown");
		const desk = await store();
		desk.answerDecision(id, DECISION_CONTINUE, "user");
		await pastUndo();
		expect(desk.getGoal(first.row.id).status).toBe("blocked");

		const again = setup();
		await again.lifecycle("session_start");
		expect(again.notices().at(-1)).toContain(`waiting on desk decision #${id}`);
		// Not inside session_start: the first tick acts.
		expect(again.sent()).toHaveLength(0);
		await tick(DECISION_POLL_MS);
		expect(desk.getGoal(first.row.id).status).toBe("active");
		expect(again.sent().at(-1)?.[0].customType).toBe(GOAL_CONTINUE_MESSAGE_TYPE);
	});

	it("acts at /goal status without waiting for the poll", async () => {
		const { desk, row, run, notices } = await stopped();
		desk.answerDecision(row.decisionId ?? 0, DECISION_STOP, "user");
		// Past the undo window without a tick of the poll.
		vi.setSystemTime(Date.now() + UNDO_MS + 1);
		await run("");
		expect(desk.getGoal(row.id).status).toBe("cleared");
		expect(notices().at(-1)).toContain("No active goal");
	});

	it("withdraws the decision as the agent on /goal off", async () => {
		const { desk, row, run } = await stopped();
		const id = row.decisionId ?? 0;
		await run("off");
		expect(desk.getGoal(row.id).status).toBe("cleared");
		expect(desk.getDecision(id)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
	});

	it("does not act on a Continue that an agent recorded: the goal stays blocked and a fresh decision waits for the user", async () => {
		const { desk, row, notices, sent } = await stopped();
		const id = row.decisionId ?? 0;
		const count = sent().length;
		desk.answerDecision(id, DECISION_CONTINUE, "agent");
		await tick(DECISION_POLL_MS * 4);
		const after = desk.getGoal(row.id);
		expect(after).toMatchObject({
			status: "blocked",
			continuations: row.continuations,
			attempts: row.attempts,
			staleRuns: row.staleRuns,
		});
		expect(after.decisionId).toBeTypeOf("number");
		expect(after.decisionId).not.toBe(id);
		const fresh = desk.getDecision(after.decisionId ?? 0);
		expect(fresh).toMatchObject({
			status: "open",
			question: "Goal stopped: make tests pass",
			options: [DECISION_CONTINUE, DECISION_CHANGE, DECISION_STOP],
			source: "pi:sess1",
		});
		// The same content: the agent did not change the decision, only answered it.
		expect(fresh.context).toBe(desk.getDecision(id).context);
		expect(fresh.context).toContain("Stopped by: continuation limit reached: 1 of 1");
		expect(desk.getDecision(id)).toMatchObject({ status: "decided", answeredBy: "agent" });
		expect(sent()).toHaveLength(count);
		const told = notices().filter((notice) => notice.includes("was answered by an agent"));
		expect(told).toEqual([
			`Goal stays blocked: desk decision #${id} was answered by an agent; only the user can answer a goal decision. Answer the new desk decision #${fresh.id} with /desk.`,
		]);
		expect(desk.listDecisions()).toHaveLength(1);

		// The user's answer to the fresh decision acts.
		desk.answerDecision(fresh.id, DECISION_CONTINUE, "user");
		await pastUndo();
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", continuations: 1 });
		expect(sent()).toHaveLength(count + 1);
	});

	it("does not clear the goal on a Stop that an agent recorded", async () => {
		const { desk, row } = await stopped();
		const id = row.decisionId ?? 0;
		desk.answerDecision(id, DECISION_STOP, "agent");
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(desk.getGoal(row.id).decisionId).not.toBe(id);
	});

	it("stays blocked once, with no new decision, when the store refuses the fresh one", async () => {
		const { desk, row, notices } = await stopped();
		const id = row.decisionId ?? 0;
		for (let i = 0; i < OPEN_LIMITS.perSource - 1; i++) desk.addDecision({ question: `q${i}`, source: "pi:sess1" });
		desk.answerDecision(id, DECISION_CONTINUE, "agent");
		// The answered one left room for one more: fill it.
		desk.addDecision({ question: "last", source: "pi:sess1" });
		await tick(DECISION_POLL_MS * 4);
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		const told = notices().filter((notice) => notice.includes("could not open a new one"));
		expect(told).toHaveLength(1);
		expect(told[0]).toMatch(
			new RegExp(
				`^Goal stays blocked: desk decision #${id} was answered by an agent; only the user can answer a goal decision\\. mono-goal could not open a new one: `,
			),
		);
	});

	it("does not act on a decision that changed after mono-goal opened it, and opens a fresh one", async () => {
		const { desk, row, notices } = await stopped();
		const id = row.decisionId ?? 0;
		desk.reviseDecision(id, { options: [DECISION_CONTINUE] });
		await tick(DECISION_POLL_MS);
		expect(desk.getDecision(id)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
		const after = desk.getGoal(row.id);
		expect(after.status).toBe("blocked");
		expect(after.decisionId).not.toBe(id);
		expect(desk.getDecision(after.decisionId ?? 0).options).toEqual([
			DECISION_CONTINUE,
			DECISION_CHANGE,
			DECISION_STOP,
		]);
		expect(notices().at(-1)).toContain(
			`Goal stays blocked: desk decision #${id} was changed after mono-goal opened it`,
		);
		expect(notices().at(-1)).toContain(`Answer the new desk decision #${after.decisionId} with /desk.`);

		// A revised decision that the user answered is not acted on either.
		const second = after.decisionId ?? 0;
		desk.reviseDecision(second, { context: "something else" });
		desk.answerDecision(second, DECISION_CONTINUE, "user");
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(desk.getDecision(second).deliveredAt).toBeDefined();
		expect(desk.getGoal(row.id).decisionId).not.toBe(second);
	});

	it("keeps the goal active when the turn scheduler cannot send the continuation of a Continue", async () => {
		const { desk, row, notices, pi } = await stopped();
		vi.mocked(pi.sendMessage).mockImplementationOnce(() => {
			throw new Error("host gone");
		});
		desk.answerDecision(row.decisionId ?? 0, DECISION_CONTINUE, "user");
		await pastUndo();
		// The scheduler drops a send that throws; the next settled run checks the goal again.
		expect(desk.getGoal(row.id).status).toBe("active");
		expect(vi.mocked(pi.sendMessage)).toHaveBeenCalled();
		expect(notices().at(-1)).toContain(`Goal continues with a new budget (desk decision #${row.decisionId})`);
	});

	it("gives the count of a defused Continue back", async () => {
		const { desk, row, sent, beforeStart, input } = await stopped();
		desk.answerDecision(row.decisionId ?? 0, DECISION_CONTINUE, "user");
		await pastUndo();
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", continuations: 1, attempts: { c1: 1 } });
		const [late] = sent().at(-1) ?? [];
		// The user typed before Pi ran it: the continuation no longer applies.
		await input();
		const replaced = await beforeStart({ messageType: "custom", message: late });
		expect(replaced?.message?.content).toContain("no longer applies");
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", continuations: 0, attempts: { c1: 0 } });
	});

	it("marks an answered decision delivered on /goal off, and does not act on it", async () => {
		const { desk, row, run, sent } = await stopped();
		const id = row.decisionId ?? 0;
		desk.answerDecision(id, DECISION_CONTINUE, "user");
		await run("off");
		const count = sent().length;
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("cleared");
		expect(desk.getDecision(id)).toMatchObject({ status: "decided", answeredBy: "user" });
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
		expect(sent()).toHaveLength(count);
	});

	it("marks an answered decision delivered when a new goal replaces it, and does not act on it", async () => {
		const { desk, row, run, sent } = await stopped();
		const id = row.decisionId ?? 0;
		desk.answerDecision(id, DECISION_CONTINUE, "user");
		await run("--workstream other another goal");
		const count = sent().length;
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("cleared");
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
		expect(sent()).toHaveLength(count);
	});

	it("withdraws the decision of a stored goal that this session did not load when /goal replaces it", async () => {
		const { desk, row } = await stopped();
		const id = row.decisionId ?? 0;
		// A new instance of the extension with the same session id has loaded nothing.
		const fresh = setup();
		await fresh.run("--max 1 make tests pass");
		expect(desk.getGoal(row.id).status).toBe("cleared");
		expect(desk.getDecision(id)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
	});

	it("withdraws the decision when a defused continuation revives the goal; the next stop opens a fresh one", async () => {
		const { desk, row, late, beforeStart, settle } = await stoppedWithLate();
		const old = row.decisionId ?? 0;
		expect(old).toBeGreaterThan(0);
		await beforeStart({ messageType: "custom", message: late });
		const revived = desk.getGoal(row.id);
		expect(revived.status).toBe("active");
		expect(revived.decisionId).toBeUndefined();
		expect(desk.getDecision(old)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
		await settle(); // continuation 2/2
		await settle(costed(0.3)); // stops again
		const again = desk.getGoal(row.id);
		expect(again.status).toBe("blocked");
		expect(again.decisionId).toBeTypeOf("number");
		expect(again.decisionId).not.toBe(old);
		expect(desk.getDecision(again.decisionId ?? 0).context).toContain("Cost used: $0.30");
	});

	it("does not revive a goal whose decision the user already answered: the answer acts", async () => {
		const { desk, row, late, beforeStart } = await stoppedWithLate();
		const id = row.decisionId ?? 0;
		desk.answerDecision(id, DECISION_STOP, "user");
		await beforeStart({ messageType: "custom", message: late });
		// The count is still given back.
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: id, continuations: 1 });
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("cleared");
	});
});

describe("mono-goal activation, snapshot and end of a stopped goal", () => {
	const failSaves = (desk: Awaited<ReturnType<typeof store>>, times = 1) => {
		const spy = vi.spyOn(desk, "saveCheck");
		for (let i = 0; i < times; i += 1) {
			spy.mockImplementationOnce(() => {
				throw new Error("disk full");
			});
		}
		return spy;
	};

	it("keeps a goal blocked, in memory and in the store, when the save of a revive fails", async () => {
		const { desk, row, late, beforeStart, notices, run } = await stoppedWithLate();
		const id = row.decisionId ?? 0;
		const spy = failSaves(desk);
		await beforeStart({ messageType: "custom", message: late });
		spy.mockRestore();
		expect(notices().filter((line) => line.includes("could not make it active again"))).toEqual([
			"Goal stays blocked, the goal store could not make it active again: disk full",
		]);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: id });
		expect(desk.getDecision(id).status).toBe("open");
		await run("");
		expect(notices().at(-1)).toContain(`Goal blocked (`);
		expect(notices().at(-1)).toContain(`waiting on desk decision #${id}`);
	});

	it("keeps a goal blocked, in memory and in the store, when the save of a resume fails", async () => {
		const { desk, row, run, notices } = await stopped();
		const id = row.decisionId ?? 0;
		const spy = failSaves(desk);
		await run(`resume ${WS}`);
		spy.mockRestore();
		expect(notices().at(-1)).toMatch(/^Goal resume failed, the goal store could not save it: disk full\./);
		expect(notices().at(-1)).toContain(`run /goal resume ${WS} again`);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: id });
		expect(desk.getDecision(id).status).toBe("open");
		expect(desk.getWorkstream(WS).status).toBe("blocked");
		await run("");
		expect(notices().at(-1)).toContain(`waiting on desk decision #${id}`);
		// The poll still acts on the decision.
		desk.answerDecision(id, DECISION_STOP, "user");
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("cleared");
	});

	it("keeps a goal blocked when the save of a resume by another session fails, and a second resume works", async () => {
		const { desk, row } = await stopped();
		const id = row.decisionId ?? 0;
		const other = setup("sess2");
		const spy = failSaves(desk);
		await other.run(`resume ${WS}`);
		spy.mockRestore();
		expect(other.notices().at(-1)).toMatch(/^Goal resume failed, the goal store could not save it: disk full\./);
		expect(other.notices().at(-1)).toContain(`run /goal resume ${WS} again`);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: id });
		expect(desk.getDecision(id).status).toBe("open");
		await other.run("");
		expect(other.notices().at(-1)).toContain("No active goal");
		await other.run(`resume ${WS}`);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", ownerSession: "sess2" });
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(desk.getDecision(id)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
		expect(other.notices().at(-1)).toMatch(/^Goal resumed: /);
	});

	it("keeps a goal blocked when the save of a new budget fails, says so once, and tries again", async () => {
		const { desk, row, notices, sent } = await stopped();
		const id = row.decisionId ?? 0;
		const before = sent().length;
		desk.answerDecision(id, DECISION_CONTINUE, "user");
		const spy = vi.spyOn(desk, "saveCheck").mockImplementation(() => {
			throw new Error("disk full");
		});
		await pastUndo();
		await tick(DECISION_POLL_MS * 2);
		spy.mockRestore();
		expect(notices().filter((line) => line.includes("could not save the new budget"))).toEqual([
			`Goal stays blocked, the goal store could not save the new budget of desk decision #${id}: disk full. mono-goal tries again.`,
		]);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: id, continuations: 1 });
		expect(desk.getDecision(id).deliveredAt).toBeUndefined();
		expect(sent()).toHaveLength(before);

		await tick(DECISION_POLL_MS);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", continuations: 1 });
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(desk.getDecision(id).deliveredAt).toBeDefined();
		expect(sent()).toHaveLength(before + 1);
		await tick(DECISION_POLL_MS * 2);
		expect(sent()).toHaveLength(before + 1);
	});

	it("keeps the judge model and the regression rule of the goal when the config changes during it", async () => {
		const { run, settle, notices } = setup();
		await run("make tests pass | tests pass | docs written");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(row).toMatchObject({ judgeModel: "judge/j", stopOnRegression: true });
		judged = "pass";
		await settle();
		expect(notices().at(-1)).toMatch(/^Goal not met \(1\/3\)/);
		writeFileSync(CONFIG_PATH, JSON.stringify({ judgeModel: "judge/missing", stopOnRegression: false }), "utf-8");
		judged = "fail";
		await settle();
		// The judge still ran with the model of the goal, and the regression still stops it.
		expect(notices().at(-1)).toMatch(/^Goal blocked, it needs the user: regression: c1 passed before and now fails/);
		expect(desk.getGoal(row.id)).toMatchObject({ judgeModel: "judge/j", stopOnRegression: true });
	});

	it("does not stop again on the same regression after a resume", async () => {
		const { run, settle, notices, sent } = setup();
		await run("--max-stale 10 make tests pass | tests pass | docs written");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		judged = "pass";
		await settle();
		judged = "fail";
		await settle();
		expect(notices().at(-1)).toMatch(/^Goal blocked, it needs the user: regression: c1 passed before and now fails/);
		const old = desk.getGoal(row.id).decisionId ?? 0;
		expect(old).toBeGreaterThan(0);

		await run(`resume ${WS}`);
		expect(desk.getGoal(row.id).status).toBe("active");
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(desk.getDecision(old)).toMatchObject({ status: "withdrawn", withdrawnBy: "agent" });
		const count = sent().length;
		// The stored verdict of c1 is now a fail, so the same fail is not a regression.
		await settle();
		expect(notices().at(-1)).toMatch(/^Goal not met \(2\/3\): c1 \(fail\): missing tests/);
		expect(notices().at(-1)).not.toContain("regression");
		expect(sent()).toHaveLength(count + 1);
		expect(desk.getGoal(row.id).status).toBe("active");
	});

	it("takes --no-stop-on-regression with the goal, and a resume keeps it", async () => {
		const { run, settle, notices } = setup();
		await run("--no-stop-on-regression make tests pass | tests pass | docs written");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(row.stopOnRegression).toBe(false);
		judged = "pass";
		await settle();
		judged = "fail";
		await settle();
		expect(notices().at(-1)).toMatch(/^Goal not met \(2\/3\): c1 \(regression\)/);
		await run(`resume ${WS}`);
		expect(desk.getGoal(row.id).stopOnRegression).toBe(false);
	});

	it("takes the judge model from the config once when the goal has none: at the load and at a resume", async () => {
		writeFileSync(CONFIG_PATH, JSON.stringify({}), "utf-8");
		const { run, settle, notices, lifecycle } = setup();
		await run("make tests pass");
		const desk = await store();
		const [row] = desk.listGoalsByOwner("sess1", ["active"]);
		expect(row.judgeModel).toBeUndefined();
		await settle();
		expect(notices().at(-1)).toContain("the judge model is not available");
		// The user fixes the config; the blocked goal takes it at the resume.
		writeFileSync(CONFIG_PATH, JSON.stringify({ judgeModel: "judge/j" }), "utf-8");
		await run(`resume ${WS}`);
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", judgeModel: "judge/j" });
		await settle();
		expect(notices().at(-1)).toMatch(/^Goal not met \(1\/3\)/);

		// A row with no judge model (as from before) takes it at the load.
		desk.updateGoal(row.id, { judgeModel: null }, "sess1");
		await lifecycle("session_start");
		expect((await store()).getGoal(row.id).judgeModel).toBe("judge/j");
	});

	it("sets the workstream done on Stop, and on /goal off of a blocked goal only", async () => {
		const first = await stopped();
		first.desk.answerDecision(first.row.decisionId ?? 0, DECISION_STOP, "user");
		await pastUndo();
		expect(first.desk.getWorkstream(WS).status).toBe("done");

		const second = await stopped();
		await second.run("off");
		expect(second.desk.getWorkstream(WS).status).toBe("done");

		await second.run("--workstream live make tests pass");
		await second.run("off");
		expect(second.desk.getWorkstream("live").status).toBe("active");

		// With no goal in memory, the stored blocked goal of this session is cleared and its workstream is done.
		const third = await stopped();
		const fresh = setup();
		await fresh.run("off");
		expect(third.desk.getGoal(third.row.id).status).toBe("cleared");
		expect(third.desk.getWorkstream(WS).status).toBe("done");
	});
});
