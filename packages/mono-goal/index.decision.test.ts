import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LIMITS, OPEN_LIMITS, UNDO_MS } from "@hs1n/mono-desk-store";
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

const model = { provider: "test", id: "m" } as never;
const judgeModel = { provider: "judge", id: "j" } as never;
const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");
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
	const { pi, captured } = createMockPi();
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
	};
	const lifecycle = async (name: "session_start" | "session_shutdown") => {
		for (const handler of captured.events.get(name) ?? []) {
			await handler({ type: name, reason: name === "session_start" ? "resume" : "quit" }, ctx as never);
		}
	};
	const notices = () => ctx.ui.notify.mock.calls.map((call: unknown[]) => call[0] as string);
	const sent = () =>
		vi.mocked(pi.sendMessage).mock.calls as unknown as Array<[Record<string, any>, Record<string, unknown>]>;
	return { pi, run, settle, lifecycle, notices, sent };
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

/** Let the poll run past the undo window of an answer given now. */
const pastUndo = () => vi.advanceTimersByTimeAsync(UNDO_MS + DECISION_POLL_MS);

beforeEach(async () => {
	judged = "fail";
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
		expect(decision.context).toBe(
			`Stopped by: continuation limit reached: 1 of 1\nCost used: $0.00, no cost limit\nContinuations: 1 of 1\nWorkstream: ${WS}\nOpen criteria:\n- c1 (fail): missing tests\n  Criterion: make tests pass`,
		);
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

	it("opens no second decision when the goal stops again while its decision is open", async () => {
		const { desk, row, run, settle } = await stopped();
		await run(`resume ${WS}`);
		expect(desk.getGoal(row.id).status).toBe("active");
		await settle();
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: row.decisionId });
		expect(desk.listDecisions("all")).toHaveLength(1);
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
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS);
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

	it("polls the kept decision again after a resume and a block for the user", async () => {
		const { desk, row, run, settle, notices } = await stopped();
		await run(`resume ${WS}`);
		// The active goal stops the poll.
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS);
		writeFileSync(CONFIG_PATH, JSON.stringify({}), "utf-8");
		await settle();
		expect(notices().at(-1)).toContain("the judge model is not available");
		expect(desk.getGoal(row.id)).toMatchObject({ status: "blocked", decisionId: row.decisionId });
		desk.answerDecision(row.decisionId ?? 0, DECISION_STOP, "user");
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("cleared");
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
		expect(notices().at(-1)).toBe(
			`Goal stays blocked: the user wants to change the criteria (desk decision #${row.decisionId}). Set the goal again with /goal and the new criteria.`,
		);
		const [message, options] = sent().at(-1) ?? [];
		expect(message?.customType).toBe(GOAL_DECISION_MESSAGE_TYPE);
		expect(options).toEqual({ triggerTurn: false });
	});

	it("reads a typed answer as Change and quotes it", async () => {
		const { desk, row, notices, sent } = await stopped();
		desk.answerDecision(row.decisionId ?? 0, "  use the new\nAPI  ", "user");
		await pastUndo();
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(notices().at(-1)).toContain('(desk decision #1): "use the new API". Set the goal again');
		expect(sent().at(-1)?.[0].content).toContain('change the criteria: "use the new API"');
	});

	it("honours an undo in the window", async () => {
		const { desk, row } = await stopped();
		const id = row.decisionId ?? 0;
		desk.answerDecision(id, DECISION_STOP, "user");
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS);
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
		expect(notices().at(-1)).toBe(
			`Goal stays blocked: its desk decision #${id} was withdrawn. Run /goal resume ${WS} or set the goal again.`,
		);
		// The notice comes once: the poll stops.
		const count = notices().length;
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS * 3);
		expect(notices()).toHaveLength(count);
	});

	it("stays blocked with a notice when the decision is gone", async () => {
		const { desk, row, notices } = await stopped();
		desk.saveCheck(row.id, "sess1", [], { decisionId: 9999 });
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS * 2);
		expect(desk.getGoal(row.id).status).toBe("blocked");
		expect(desk.getGoal(row.id).decisionId).toBeUndefined();
		expect(notices().at(-1)).toBe(
			`Goal stays blocked: its desk decision #9999 is gone. Run /goal resume ${WS} or set the goal again.`,
		);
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
		expect(desk.getDecision(id).deliveredAt).toBeUndefined();
		expect(desk.getGoal(row.id)).toMatchObject({ status: "active", ownerSession: "sess2", decisionId: id });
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
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS);
		expect(desk.getGoal(first.row.id).status).toBe("active");
		expect(again.sent().at(-1)?.[0].customType).toBe(GOAL_CONTINUE_MESSAGE_TYPE);
	});

	it("acts at /goal status without waiting for the poll", async () => {
		const { desk, row, run, notices } = await stopped();
		desk.answerDecision(row.decisionId ?? 0, DECISION_STOP, "agent");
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
});
