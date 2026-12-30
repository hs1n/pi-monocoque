import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Decision, DeskStore, Goal } from "@hs1n/mono-desk-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createDecisionDesk,
	DECISION_CHANGE,
	DECISION_CONTINUE,
	DECISION_POLL_MS,
	DECISION_STOP,
	type DecisionDeskDeps,
} from "./decision.js";
import type { ActiveGoal } from "./goal.js";

const NOW = new Date("2026-01-01T12:00:00.000Z");
const OPTIONS = [DECISION_CONTINUE, DECISION_CHANGE, DECISION_STOP];

function blockedGoal(): ActiveGoal {
	return {
		text: "make tests pass",
		title: "make tests pass",
		criteria: [{ id: "c1", text: "tests pass", kind: "judgment" }],
		maxTurns: 1,
		continuations: 1,
		status: "blocked",
		blockedReason: "continuation limit 1 reached. Open: c1 (fail): missing tests",
		lastVerdicts: new Map([["c1", { id: "c1", verdict: "fail", reason: "missing tests" }]]),
		decided: new Map(),
		workstream: "ws",
		ownerSession: "sess1",
		id: 7,
		decisionId: 3,
		costUsed: 0,
		costCheckedAt: NOW.toISOString(),
		maxAttempts: 2,
		maxStaleRuns: 2,
		attempts: { c1: 1 },
		staleRuns: 0,
		stopOnRegression: true,
	};
}

function decision(patch: Partial<Decision> = {}): Decision {
	return {
		id: 3,
		question: "Goal stopped: make tests pass",
		options: [...OPTIONS],
		source: "pi:sess1",
		context: "old context",
		status: "open",
		createdAt: "2026-01-01T11:00:00.000Z",
		updatedAt: "2026-01-01T11:00:00.000Z",
		...patch,
	} as Decision;
}

function fakeStore(answer: Decision) {
	const row = { id: 7, ownerSession: "sess1", status: "blocked", decisionId: 3, workstream: "ws" } as Goal;
	const store = {
		now: vi.fn(() => NOW),
		getGoal: vi.fn(() => row),
		getDecision: vi.fn(() => answer),
		markDelivered: vi.fn(),
		withdrawDecision: vi.fn(),
		saveCheck: vi.fn(() => true),
		openGoalDecision: vi.fn((_goal: number, _owner: string, input: { context?: string }) => ({
			...decision({ id: 4 }),
			context: input.context,
		})),
		getWorkstream: vi.fn(),
		upsertWorkstream: vi.fn(),
	};
	return store;
}

function setup(answer: Decision) {
	const store = fakeStore(answer);
	let goal: ActiveGoal | null = blockedGoal();
	const notices: string[] = [];
	const ctx = { ui: { notify: (message: string) => notices.push(message) } } as unknown as ExtensionContext;
	const deps = {
		pi: { sendMessage: vi.fn(), getCommands: vi.fn(() => []) },
		current: () => goal,
		drop: vi.fn(),
		onStop: vi.fn(() => {
			goal = null;
		}),
		activate: vi.fn(() => "saved" as const),
		continuations: { bump: vi.fn(), send: vi.fn() },
		store: vi.fn(async () => store as unknown as DeskStore),
		onStoreReset: vi.fn(() => () => {}),
	} satisfies DecisionDeskDeps;
	const desk = createDecisionDesk(deps);
	return {
		desk,
		deps,
		store,
		ctx,
		notices,
		goal: () => goal,
		setGoal: (next: ActiveGoal | null) => {
			goal = next;
		},
	};
}

describe("decision desk", () => {
	it("does nothing while the decision is open", async () => {
		const { desk, store, ctx, goal } = setup(decision());
		await desk.refresh(ctx);
		expect(store.markDelivered).not.toHaveBeenCalled();
		expect(store.saveCheck).not.toHaveBeenCalled();
		expect(goal()?.decisionId).toBe(3);
	});

	it("waits out the undo window of a user's answer", async () => {
		const { desk, store, ctx, deps } = setup(
			decision({ status: "decided", answer: DECISION_STOP, answeredBy: "user", updatedAt: NOW.toISOString() }),
		);
		await desk.refresh(ctx);
		expect(store.markDelivered).not.toHaveBeenCalled();
		expect(deps.onStop).not.toHaveBeenCalled();
	});

	it("acts on a user's Stop after the undo window", async () => {
		const { desk, store, ctx, deps, notices } = setup(
			decision({ status: "decided", answer: DECISION_STOP, answeredBy: "user" }),
		);
		await desk.refresh(ctx);
		expect(store.markDelivered).toHaveBeenCalledWith([3]);
		expect(store.saveCheck).toHaveBeenCalledWith(7, "sess1", [], { status: "cleared", decisionId: null });
		expect(deps.onStop).toHaveBeenCalledOnce();
		expect(notices.at(-1)).toContain("Goal stopped by desk decision #3");
	});

	it("does not act on an agent's answer: a fresh decision with the same context takes its place", async () => {
		const { desk, store, ctx, deps, goal, notices } = setup(
			decision({ status: "decided", answer: DECISION_CONTINUE, answeredBy: "agent" }),
		);
		await desk.refresh(ctx);
		expect(deps.activate).not.toHaveBeenCalled();
		expect(store.markDelivered).toHaveBeenCalledWith([3]);
		expect(store.openGoalDecision.mock.calls[0]?.[2]).toMatchObject({ context: "old context", options: OPTIONS });
		expect(goal()?.decisionId).toBe(4);
		expect(notices.at(-1)).toContain("only the user can answer a goal decision");
	});

	it("names /desk for the fresh decision only when an extension registered /desk", async () => {
		const agent = decision({ status: "decided", answer: DECISION_CONTINUE, answeredBy: "agent" });
		const without = setup(agent);
		await without.desk.refresh(without.ctx);
		expect(without.notices.at(-1)).toContain(
			"Waiting on the new desk decision #4. Run /goal resume ws to continue with the same limits, or /goal off to stop the goal.",
		);
		expect(without.notices.at(-1)).not.toContain("/desk");

		const withDesk = setup(agent);
		withDesk.deps.pi.getCommands.mockReturnValue([{ name: "desk", source: "extension", sourceInfo: {} }] as never);
		await withDesk.desk.refresh(withDesk.ctx);
		expect(withDesk.notices.at(-1)).toContain("Answer the new desk decision #4 with /desk.");
	});

	it("gives a user's Continue a new budget and sends one continuation", async () => {
		const { desk, ctx, deps } = setup(decision({ status: "decided", answer: DECISION_CONTINUE, answeredBy: "user" }));
		await desk.refresh(ctx);
		expect(deps.activate).toHaveBeenCalledOnce();
		expect(deps.continuations.bump).toHaveBeenCalledOnce();
		expect(deps.continuations.send).toHaveBeenCalledWith(
			ctx,
			expect.objectContaining({ continuations: 1, attempts: { c1: 1 } }),
			[{ id: "c1", verdict: "fail", reason: "missing tests" }],
			`desk decision #3: ${DECISION_CONTINUE}`,
			"The user chose to continue the goal with a new budget.",
		);
	});

	it("acts once when two polls overlap", async () => {
		const { desk, store, ctx, deps } = setup(
			decision({ status: "decided", answer: DECISION_STOP, answeredBy: "user" }),
		);
		await Promise.all([desk.refresh(ctx), desk.refresh(ctx)]);
		expect(store.getGoal).toHaveBeenCalledOnce();
		expect(deps.onStop).toHaveBeenCalledOnce();
	});

	it("does not act when the goal changed while the store opened", async () => {
		const { desk, store, ctx, deps, setGoal } = setup(
			decision({ status: "decided", answer: DECISION_STOP, answeredBy: "user" }),
		);
		deps.store.mockImplementationOnce(async () => {
			setGoal(blockedGoal());
			return store as unknown as DeskStore;
		});
		await desk.refresh(ctx);
		expect(store.getGoal).not.toHaveBeenCalled();
	});
});

describe("decision desk poll", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("runs one timer with the latest ctx", async () => {
		const { desk, store, deps } = setup(decision({ status: "decided", answer: DECISION_STOP, answeredBy: "user" }));
		const first = { ui: { notify: vi.fn() } };
		const second = { ui: { notify: vi.fn() } };
		desk.watch(first as unknown as ExtensionContext);
		desk.watch(second as unknown as ExtensionContext);
		expect(deps.onStoreReset).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS);
		expect(store.getGoal).toHaveBeenCalledOnce();
		expect(first.ui.notify).not.toHaveBeenCalled();
		expect(second.ui.notify).toHaveBeenCalledWith(
			expect.stringContaining("Goal stopped by desk decision #3"),
			"info",
		);
	});

	it("stops its timer at stop", async () => {
		const { desk, store, ctx } = setup(decision());
		desk.watch(ctx);
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS);
		expect(store.getGoal).toHaveBeenCalledOnce();
		desk.stop();
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS * 3);
		expect(store.getGoal).toHaveBeenCalledOnce();
	});

	it("starts no timer for a goal that waits on no decision", async () => {
		const { desk, store, ctx, goal } = setup(decision());
		delete goal()?.decisionId;
		desk.watch(ctx);
		await vi.advanceTimersByTimeAsync(DECISION_POLL_MS * 2);
		expect(store.getGoal).not.toHaveBeenCalled();
	});
});
