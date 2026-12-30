import { describe, expect, it, vi } from "vitest";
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
	const sendMessage = vi.fn();
	const queue = createContinuations<ContinuedGoal>({ sendMessage });
	const details = () => (sendMessage.mock.calls.at(-1) as [{ details: Record<string, unknown> }])[0].details;
	return { sendMessage, queue, details };
}

describe("continuations", () => {
	it("sends one payload with the generation, and an intro before the prompt", () => {
		const { sendMessage, queue, details } = setup();
		const goal = goalWith();
		queue.bump();
		queue.send(goal, [fail], "c1 (fail): missing tests", "The user chose to continue.");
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
		queue.reset();
		expect(queue.take(details(), goal)).toEqual({ refunded: undefined });
		expect(goal.continuations).toBe(1);
	});

	it("forgets a continuation whose send throws, and throws again", () => {
		const { sendMessage, queue } = setup();
		sendMessage.mockImplementationOnce(() => {
			throw new Error("host gone");
		});
		const goal = goalWith();
		expect(() => queue.send(goal, [fail], "r")).toThrow("host gone");
		queue.bump();
		expect(queue.take({ generation: 0 }, goal)).toEqual({ refunded: undefined });
		expect(goal.continuations).toBe(1);
	});

	it("puts a superseded note in place of a stale one", () => {
		expect(supersededMessage()).toMatchObject({
			customType: GOAL_CONTINUE_MESSAGE_TYPE,
			display: true,
			details: { superseded: true },
		});
	});
});
