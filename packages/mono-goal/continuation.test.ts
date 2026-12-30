import { SETTLE_DELAY_MS, turnScheduler } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type ContinuedGoal,
	createContinuations,
	GOAL_CONTINUE_MESSAGE_TYPE,
	supersededMessage,
} from "./continuation.js";
import type { CriterionVerdict } from "./judge.js";

function goalWith(continuations = 1, attempts: Record<string, number> = { c1: 1 }): ContinuedGoal {
	return {
		text: "make tests pass",
		title: "make tests pass",
		criteria: [{ id: "c1", text: "tests pass", kind: "judgment" }],
		continuations,
		maxTurns: 3,
		attempts,
	};
}

const fail: CriterionVerdict = { id: "c1", verdict: "fail", reason: "missing tests" };

function setup() {
	const { pi } = createMockPi();
	const ctx = createMockCtx({ sessionId: "sess1" }) as never;
	const sendMessage = pi.sendMessage as ReturnType<typeof vi.fn>;
	const raw = createContinuations<ContinuedGoal>(pi);
	// The tests send with one session context.
	const queue = {
		...raw,
		send: (goal: ContinuedGoal, verdicts: CriterionVerdict[], reason: string, intro?: string) =>
			raw.send(ctx, goal, verdicts, reason, intro),
	};
	const scheduler = turnScheduler(pi, ctx);
	/** The details of the waiting request, or of the last sent message. */
	const details = () =>
		(scheduler.pending().at(-1)?.message.details ??
			(sendMessage.mock.calls.at(-1) as [{ details: Record<string, unknown> }])[0].details) as Record<
			string,
			unknown
		>;
	return { pi, ctx, sendMessage, queue, raw, scheduler, details };
}

describe("continuations", () => {
	// The turn scheduler sends after a timer.
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("sends one payload with the generation, and an intro before the prompt", () => {
		const { sendMessage, queue, details } = setup();
		const goal = goalWith();
		queue.bump();
		queue.send(goal, [fail], "c1 (fail): missing tests", "The user chose to continue.");
		expect(sendMessage).not.toHaveBeenCalled();
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		const [message, options] = sendMessage.mock.calls[0] as [Record<string, unknown>, unknown];
		expect(message.customType).toBe(GOAL_CONTINUE_MESSAGE_TYPE);
		expect(String(message.content)).toMatch(
			/^The user chose to continue\.\n\nGoal check: the goal is not achieved yet\./,
		);
		expect(options).toEqual({ triggerTurn: true, deliverAs: "followUp" });
		expect(details()).toMatchObject({ goal: "make tests pass", continuation: 1, maxTurns: 3, generation: 1 });
	});

	it("is current while no bump came after the send", () => {
		const { queue, details } = setup();
		const goal = goalWith();
		queue.send(goal, [fail], "r");
		expect(queue.take(details(), goal)).toBe("current");
		expect(goal.continuations).toBe(1);
	});

	it("gives the count and the attempts back once, when a bump made it stale", () => {
		const { queue, details } = setup();
		const goal = goalWith(2, { c1: 2 });
		queue.send(goal, [fail], "r");
		const sent = details();
		queue.bump();
		expect(queue.take(sent, goal)).toEqual({ refunded: goal });
		expect(goal).toMatchObject({ continuations: 1, attempts: { c1: 1 } });
		expect(queue.take(sent, goal)).toEqual({ refunded: undefined });
		expect(goal.continuations).toBe(1);
	});

	it("gives nothing back to another goal, or to a goal with no count left", () => {
		const { queue, details } = setup();
		const goal = goalWith();
		queue.send(goal, [fail], "r");
		const sent = details();
		queue.bump();
		expect(queue.take(sent, goalWith())).toEqual({ refunded: undefined });
		goal.continuations = 0;
		queue.send(goal, [fail], "r");
		const empty = details();
		queue.bump();
		expect(queue.take(empty, goal)).toEqual({ refunded: undefined });
	});

	it("is stale with no give-back for an unknown generation", () => {
		const { queue } = setup();
		queue.bump();
		expect(queue.take({ generation: 99 }, goalWith())).toEqual({ refunded: undefined });
		expect(queue.take(undefined, goalWith())).toEqual({ refunded: undefined });
	});

	it("forgets every queued continuation at a reset", () => {
		const { queue, details } = setup();
		const goal = goalWith();
		queue.send(goal, [fail], "r");
		const sent = details();
		queue.reset();
		expect(queue.take(sent, goal)).toEqual({ refunded: undefined });
		expect(goal.continuations).toBe(1);
	});

	it("asks the turn scheduler for the turn, with the goal source and the goal id as the key", () => {
		const { queue, scheduler, sendMessage } = setup();
		const goal = { ...goalWith(), id: 7 };
		queue.send(goal, [fail], "r");
		queue.send(goal, [fail], "r2");
		const pending = scheduler.pending();
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			source: "goal",
			key: "7",
			deliverAs: "followUp",
			message: { customType: GOAL_CONTINUE_MESSAGE_TYPE, display: true, details: { reason: "r2" } },
		});
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(sendMessage).toHaveBeenCalledTimes(1);
		expect(scheduler.pending()).toHaveLength(0);
	});

	it("tells a waiting continuation apart: current, stale, or sent while it waited at the run start", () => {
		const { queue, details } = setup();
		const goal = goalWith();
		expect(queue.waiting()).toBeUndefined();
		queue.send(goal, [fail], "r");
		expect(queue.waiting()).toBe("current");
		queue.runStarts();
		queue.bump();
		expect(queue.waiting()).toBe("stale");
		queue.send(goal, [fail], "r");
		const sent = details();
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		// Sent, but Pi deferred it: it waited when the run started and is not taken yet.
		expect(queue.waiting()).toBe("current");
		expect(queue.take(sent, goal)).toBe("current");
		expect(queue.waiting()).toBeUndefined();
	});

	it("withdraws a waiting continuation with its count and attempts given back", () => {
		const { queue, scheduler, sendMessage } = setup();
		const goal = goalWith(2, { c1: 2 });
		queue.send(goal, [fail], "r");
		queue.withdraw(goal);
		expect(scheduler.pending()).toHaveLength(0);
		expect(goal).toMatchObject({ continuations: 1, attempts: { c1: 1 } });
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("cancels a waiting continuation with no give-back, at a cancel and at a reset", () => {
		const { queue, scheduler, sendMessage } = setup();
		const goal = goalWith(2, { c1: 2 });
		queue.send(goal, [fail], "r");
		queue.cancel();
		expect(scheduler.pending()).toHaveLength(0);
		queue.send(goal, [fail], "r");
		queue.reset();
		expect(scheduler.pending()).toHaveLength(0);
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(sendMessage).not.toHaveBeenCalled();
		expect(goal).toMatchObject({ continuations: 2, attempts: { c1: 2 } });
	});

	it("puts a superseded note in place of a stale one", () => {
		expect(supersededMessage()).toMatchObject({
			customType: GOAL_CONTINUE_MESSAGE_TYPE,
			display: true,
			details: { superseded: true },
		});
	});
});
