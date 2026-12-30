/**
 * continuation — the follow-up message that pushes the agent on, and the
 * generation rule that defuses a stale one. It owns the generation, the map
 * of queued continuations and the one turn request. The check and the
 * "Continue" answer of a desk decision both send through `send`. The turn
 * scheduler of `@hs1n/mono-turn-kit` starts the turn (source "goal").
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type TurnRequest, type TurnScheduler, turnScheduler } from "@hs1n/mono-turn-kit";
import { capOutputTails, showCommand } from "./commands.js";
import { type ActiveGoal, verdictLabel } from "./goal.js";
import type { CriterionVerdict } from "./judge.js";

export const GOAL_CONTINUE_MESSAGE_TYPE = "mono-goal-continue";

const SUPERSEDED_PROMPT =
	"The goal continuation just above no longer applies: the user sent input or changed the goal since it was queued. Do not act on it. Reply with one short line.";

/** The message that takes the place of a stale continuation. */
export function supersededMessage() {
	return {
		customType: GOAL_CONTINUE_MESSAGE_TYPE,
		content: SUPERSEDED_PROMPT,
		display: true,
		details: { superseded: true },
	};
}

/** The fields of a goal that a continuation reads and gives back. */
export type ContinuedGoal = Pick<
	ActiveGoal,
	"id" | "text" | "title" | "criteria" | "continuations" | "maxTurns" | "attempts"
>;

/** `text` in a code fence longer than any backtick run in it. */
function fenced(text: string): string {
	const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longest + 1);
	return `${fence}\n${text}\n${fence}`;
}

/** The continuation text. `notPassed` has its output tails cut already. */
function continuePrompt(goal: Pick<ActiveGoal, "title" | "criteria">, notPassed: CriterionVerdict[]): string {
	let judged = false;
	let commands = false;
	const lines = notPassed.map((verdict) => {
		const criterion = goal.criteria.find((c) => c.id === verdict.id);
		if (criterion?.kind === "command") commands = true;
		else judged = true;
		const command = criterion?.command ? `\n  Command: ${showCommand(criterion.command)}` : "";
		const line = `- ${verdict.id} (${verdictLabel(verdict)}): ${criterion?.text ?? ""}${command}\n  Reason: ${verdict.reason}`;
		return verdict.outputTail ? `${line}\n  Output (end):\n${fenced(verdict.outputTail)}` : line;
	});
	const next: string[] = [];
	if (judged) {
		next.push(
			"The next check reads only the tool calls and results of your next run. Show tool evidence again for each criterion named here.",
		);
	}
	if (commands) next.push("The next check runs each command criterion again itself, after your next run.");
	return `Goal check: the goal is not achieved yet.

Goal: ${goal.title}

Criteria that did not pass:
${lines.join("\n")}

${next.join("\n")}
Keep working on these criteria. Finish with your answer when you believe they are met.`;
}

/** What `take` found: the continuation applies, or it is stale and maybe gave its count back to `refunded`. */
export type Taken<G> = "current" | { refunded: G | undefined };

/**
 * A continuation that has not run yet, at the end of a run: `current` waits for
 * its turn and still applies, `stale` waits in the scheduler but no longer applies.
 */
export type Waiting = "current" | "stale" | undefined;

export interface Continuations<G extends ContinuedGoal> {
	/** A queued continuation stops applying: the goal is set, cleared or achieved, the user starts a run, or a check begins. */
	bump(): void;
	/** A bump that also forgets every queued continuation and cancels the waiting request, so none gives its count back. */
	reset(): void;
	/** Cancel the waiting request of the turn scheduler, with no give-back: the goal stops, is cleared or is replaced. */
	cancel(): void;
	/**
	 * Ask the turn scheduler for one continuation in the current generation, for
	 * the criteria in `verdicts`. `intro` comes before the prompt. A second send
	 * replaces a request of the same goal that waits.
	 */
	send(ctx: ExtensionContext, goal: G, verdicts: CriterionVerdict[], reason: string, intro?: string): void;
	/**
	 * Read a continuation that is about to run. A stale one that was queued for
	 * `current`, while it has a count, gives its count and its attempts back.
	 */
	take(details: unknown, current: G | null): Taken<G>;
	/** True when a continuation with `details` still applies. Pure: it changes nothing, as `take` does. */
	isCurrent(details: unknown): boolean;
	/** A run starts: record if a continuation waits in the scheduler, so this run is not the continuation's run. */
	runStarts(): void;
	/**
	 * At the end of a run: a continuation that did not run yet. It waits in the
	 * scheduler now, or it waited when the run started and is sent but not taken.
	 */
	waiting(): Waiting;
	/** Cancel the waiting request and give its count and its attempts back to `current`. */
	withdraw(current: G | null): void;
}

/** The generation in the details of a continuation, if it has one. */
function generationOf(details: unknown): number | undefined {
	const value = (details as { generation?: unknown } | undefined)?.generation;
	return typeof value === "number" ? value : undefined;
}

export function createContinuations<G extends ContinuedGoal>(pi: ExtensionAPI): Continuations<G> {
	// A continuation waits in the turn scheduler, and Pi can defer one that the
	// scheduler sent, until input the user gave meanwhile has run. So it can arrive stale.
	let generation = 0;
	// The goal each queued continuation was counted against, and the criteria it
	// named, by its generation. A continuation defused before it ran gives its
	// count and its attempts back.
	const queued = new Map<number, { goal: G; ids: string[] }>();
	// The scheduler handle of the last send. A handle of an ended session does nothing.
	let scheduler: TurnScheduler | undefined;
	// The generation of the last request.
	let requested: number | undefined;
	// A continuation waited in the scheduler when the current run started.
	let waitedAtStart = false;

	const waitingRequest = (): TurnRequest | undefined => scheduler?.pending().find((req) => req.source === "goal");

	/** Give the count and the attempts of generation `sent` back to `current`, if it was counted against it. */
	const giveBack = (sent: number | undefined, current: G | null): G | undefined => {
		const entry = sent === undefined ? undefined : queued.get(sent);
		if (sent !== undefined) queued.delete(sent);
		const sentFor = entry?.goal;
		if (!entry || !sentFor || sentFor !== current || sentFor.continuations <= 0) return undefined;
		sentFor.continuations -= 1;
		for (const id of entry.ids) {
			if ((sentFor.attempts[id] ?? 0) > 0) sentFor.attempts[id] -= 1;
		}
		return sentFor;
	};

	const cancel = () => {
		const req = waitingRequest();
		scheduler?.cancel("goal");
		const sent = generationOf(req?.message.details);
		if (sent !== undefined) queued.delete(sent);
	};

	return {
		bump() {
			generation += 1;
		},
		reset() {
			generation += 1;
			scheduler?.cancel("goal");
			queued.clear();
			requested = undefined;
			waitedAtStart = false;
		},
		cancel,
		send(ctx, goal, verdicts, reason, intro) {
			const sent = generation;
			// A waiting request of this goal is replaced: it never runs, so it gives nothing back.
			const replaced = generationOf(waitingRequest()?.message.details);
			if (replaced !== undefined && replaced !== sent) queued.delete(replaced);
			queued.set(sent, { goal, ids: verdicts.map((verdict) => verdict.id) });
			requested = sent;
			const shown = capOutputTails(verdicts);
			const prompt = continuePrompt(goal, shown);
			scheduler = turnScheduler(pi, ctx);
			scheduler.request({
				source: "goal",
				key: goal.id === undefined ? "unsaved" : String(goal.id),
				message: {
					customType: GOAL_CONTINUE_MESSAGE_TYPE,
					content: intro === undefined ? prompt : `${intro}\n\n${prompt}`,
					display: true,
					details: {
						goal: goal.text,
						continuation: goal.continuations,
						maxTurns: goal.maxTurns,
						reason,
						verdicts: shown,
						generation: sent,
					},
				},
				deliverAs: "followUp",
			});
		},
		take(details, current) {
			const value = generationOf(details);
			if (value !== undefined && value === generation) {
				queued.delete(value);
				return "current";
			}
			// It never pushed the agent on: give its count and its attempts back to the
			// goal it was counted against, if that goal is still the current one.
			return { refunded: giveBack(value, current) };
		},
		isCurrent(details) {
			const value = generationOf(details);
			return value !== undefined && value === generation;
		},
		runStarts() {
			waitedAtStart = waitingRequest() !== undefined;
		},
		waiting() {
			const req = waitingRequest();
			if (req) return generationOf(req.message.details) === generation ? "current" : "stale";
			// Sent while a hook of another extension still ran: Pi deferred it, and it did not run yet.
			if (waitedAtStart && requested === generation && queued.has(requested)) return "current";
			return undefined;
		},
		withdraw(current) {
			const req = waitingRequest();
			if (!req) return;
			scheduler?.cancel("goal");
			giveBack(generationOf(req.message.details), current);
		},
	};
}
