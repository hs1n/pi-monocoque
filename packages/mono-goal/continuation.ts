/**
 * continuation — the follow-up message that pushes the agent on, and the
 * generation rule that defuses a stale one. It owns the generation, the map
 * of queued continuations and the one `sendMessage` payload. The check and
 * the "Continue" answer of a desk decision both send through `send`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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
export type ContinuedGoal = Pick<ActiveGoal, "text" | "title" | "criteria" | "continuations" | "maxTurns" | "attempts">;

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

export interface Continuations<G extends ContinuedGoal> {
	/** A queued continuation stops applying: the goal is set, cleared or achieved, the user starts a run, or a check begins. */
	bump(): void;
	/** A bump that also forgets every queued continuation, so none gives its count back. */
	reset(): void;
	/**
	 * Send one continuation in the current generation, for the criteria in
	 * `verdicts`. `intro` comes before the prompt. A throw of `sendMessage`
	 * forgets the continuation and is thrown again.
	 */
	send(goal: G, verdicts: CriterionVerdict[], reason: string, intro?: string): void;
	/**
	 * Read a continuation that is about to run. A stale one that was queued for
	 * `current`, while it has a count, gives its count and its attempts back.
	 */
	take(details: unknown, current: G | null): Taken<G>;
}

export function createContinuations<G extends ContinuedGoal>(pi: Pick<ExtensionAPI, "sendMessage">): Continuations<G> {
	// Pi defers a continuation sent from agent_settled until input the user gave
	// meanwhile has run, so it can arrive stale.
	let generation = 0;
	// The goal each queued continuation was counted against, and the criteria it
	// named, by its generation. A continuation defused before it ran gives its
	// count and its attempts back.
	const queued = new Map<number, { goal: G; ids: string[] }>();

	return {
		bump() {
			generation += 1;
		},
		reset() {
			generation += 1;
			queued.clear();
		},
		send(goal, verdicts, reason, intro) {
			const sent = generation;
			queued.set(sent, { goal, ids: verdicts.map((verdict) => verdict.id) });
			const shown = capOutputTails(verdicts);
			const prompt = continuePrompt(goal, shown);
			try {
				pi.sendMessage(
					{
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
					{ triggerTurn: true, deliverAs: "followUp" },
				);
			} catch (error) {
				queued.delete(sent);
				throw error;
			}
		},
		take(details, current) {
			const value = (details as { generation?: unknown } | undefined)?.generation;
			const sent = typeof value === "number" ? queued.get(value) : undefined;
			if (typeof value === "number") queued.delete(value);
			if (value === generation) return "current";
			// It never pushed the agent on: give its count and its attempts back to the
			// goal it was counted against, if that goal is still the current one.
			const sentFor = sent?.goal;
			if (!sent || !sentFor || sentFor !== current || sentFor.continuations <= 0) return { refunded: undefined };
			sentFor.continuations -= 1;
			for (const id of sent.ids) {
				if ((sentFor.attempts[id] ?? 0) > 0) sentFor.attempts[id] -= 1;
			}
			return { refunded: sentFor };
		},
	};
}
