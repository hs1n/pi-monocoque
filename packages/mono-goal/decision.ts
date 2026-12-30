/**
 * decision — the one desk decision of a stopped goal, and the poll that acts
 * on the user's answer. `createDecisionDesk` keeps the poll timer private:
 * the caller opens a decision at a stop, closes one when a goal ends, and
 * starts or stops the watch.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	type Decision,
	DeskError,
	type DeskStore,
	type Goal,
	type GoalPatch,
	isUndoable,
	LIMITS,
} from "@hs1n/mono-desk-store";
import { formatUsd, type GoalSnapshot, withoutDeskNote } from "./command.js";
import type { Continuations } from "./continuation.js";
import type { Criterion } from "./criteria.js";
import {
	type ActiveGoal,
	clampReason,
	clip,
	errorText,
	hasDeskCommand,
	isNotFound,
	notify,
	type SaveResult,
	syncWorkstream,
	verdictLabel,
	withStore,
} from "./goal.js";
import type { CriterionVerdict } from "./judge.js";
import type { LimitName } from "./limits.js";

/** The note to the agent that the user wants new criteria. It starts no turn. */
export const GOAL_DECISION_MESSAGE_TYPE = "mono-goal-decision";

/** How often the owner session reads the desk decision of its stopped goal: the cadence of the desk watcher. */
export const DECISION_POLL_MS = 3000;
export const DECISION_CONTINUE = "Continue with a new budget";
export const DECISION_CHANGE = "Change the criteria";
export const DECISION_STOP = "Stop the goal";
/** The options of a goal's desk decision, in the order mono-goal writes them. */
const DECISION_OPTIONS = [DECISION_CONTINUE, DECISION_CHANGE, DECISION_STOP] as const;
/** The end of a command's output that the decision context shows. */
const DECISION_TAIL_LIMIT = 300;

/** What a limit stop gives its desk decision: the limits that hold, the stop sentence and the open verdicts. */
export interface LimitStopInfo {
	limits: LimitName[];
	head: string;
	open: CriterionVerdict[];
}

/** The note of a blocked goal on the desk decision it waits on. `desk` is false when no extension registered /desk. */
export const waitingNote = (id: number, workstream: string, desk: boolean) =>
	desk
		? `Waiting on desk decision #${id}; answer it with /desk.`
		: `Waiting on desk decision #${id}. ${withoutDeskNote(workstream)}.`;

/** The end of a command output on one line, at most `DECISION_TAIL_LIMIT` code points. */
function shortTail(tail: string): string {
	const chars = Array.from(tail.replace(/\s+/g, " ").trim());
	return chars.length > DECISION_TAIL_LIMIT ? `…${chars.slice(-DECISION_TAIL_LIMIT).join("")}` : chars.join("");
}

/** Regressions first, then fails, then the rest: the order of importance in a decision. */
function importance(verdict: CriterionVerdict): number {
	if (verdict.regression) return 0;
	return verdict.verdict === "fail" ? 1 : 2;
}

/**
 * The context of a stop's desk decision, at most `LIMITS.context` long: the
 * limit that stopped the goal and the cost come first. Then each open
 * criterion gets one line with its verdict and reason, regressions first.
 * The room that is left goes, in that order, to the criterion text, the exit
 * code and the end of the output of each one. A criterion line that does not
 * fit is counted, not cut.
 */
export function decisionContext(
	goal: Pick<GoalSnapshot, "continuations" | "maxTurns" | "costUsed" | "maxCostUsd" | "workstream"> & {
		criteria: readonly Criterion[];
	},
	head: string,
	open: readonly CriterionVerdict[],
): string {
	const used = formatUsd(goal.costUsed ?? 0);
	const cost = goal.maxCostUsd === undefined ? `${used}, no cost limit` : `${used} of ${formatUsd(goal.maxCostUsd)}`;
	// Room for the count of the criteria left out.
	const room = LIMITS.context - 40;
	const header = clip(
		`Stopped by: ${head}\nCost used: ${cost}\nContinuations: ${goal.continuations} of ${goal.maxTurns}\nWorkstream: ${goal.workstream ?? ""}\nOpen criteria:`,
		room,
	);
	const sorted = [...open].sort((a, b) => importance(a) - importance(b));
	let length = header.length;
	const shown: Array<{ verdict: CriterionVerdict; line: string; details: string[] }> = [];
	for (const verdict of sorted) {
		const line = `\n- ${verdict.id} (${verdictLabel(verdict)}): ${clampReason(verdict.reason)}`;
		if (length + line.length > room) break;
		length += line.length;
		shown.push({ verdict, line, details: [] });
	}
	const left = sorted.length - shown.length;
	const add = (entry: (typeof shown)[number], detail: string) => {
		if (length + detail.length > room) return;
		length += detail.length;
		entry.details.push(detail);
	};
	for (const entry of shown) {
		const criterion = goal.criteria.find((c) => c.id === entry.verdict.id);
		if (criterion?.text) add(entry, `\n  Criterion: ${clampReason(criterion.text)}`);
	}
	for (const entry of shown) {
		if (entry.verdict.exitCode !== undefined) add(entry, `\n  Exit code: ${entry.verdict.exitCode}`);
	}
	for (const entry of shown) {
		if (entry.verdict.outputTail) add(entry, `\n  Output (end): ${shortTail(entry.verdict.outputTail)}`);
	}
	let text = header + shown.map((entry) => entry.line + entry.details.join("")).join("");
	if (left > 0) text += `\n[${left} more ${left === 1 ? "criterion" : "criteria"} not shown]`;
	return clip(text, LIMITS.context);
}

/**
 * Every open criterion of a stop for its desk decision: the verdict of this
 * check when it has one (with its regression, exit code and output), else the
 * last verdict, else `unknown`. A check where the judge failed or was skipped
 * thus still names the judgment criteria.
 */
export function stopVerdicts(goal: ActiveGoal, fresh: readonly CriterionVerdict[]): CriterionVerdict[] {
	return goal.criteria
		.map(
			(criterion): CriterionVerdict =>
				fresh.find((verdict) => verdict.id === criterion.id) ??
				goal.lastVerdicts.get(criterion.id) ?? { id: criterion.id, verdict: "unknown", reason: "no verdict yet" },
		)
		.filter((verdict) => verdict.verdict !== "pass")
		.map((verdict) => ({ ...verdict, reason: clampReason(verdict.reason) }));
}

/** The question of a goal's desk decision. */
function decisionQuestion(goal: Pick<ActiveGoal, "title">): string {
	return clip(`Goal stopped: ${goal.title.replace(/\s+/g, " ").trim()}`, LIMITS.question);
}

/** Whether `options` are the options mono-goal wrote, in its order. */
function sameOptions(options: readonly string[]): boolean {
	return options.length === DECISION_OPTIONS.length && options.every((option, i) => option === DECISION_OPTIONS[i]);
}

/** The stop sentence of a blocked reason, without its `Open:` part. */
function stopHead(reason: string | undefined): string {
	const text = reason ?? "";
	const at = text.indexOf(". Open: ");
	return at === -1 ? text : text.slice(0, at);
}

/** The criteria that did not pass at their last verdict; one with no verdict is open. All of them when none is open. */
function openVerdicts(goal: ActiveGoal): CriterionVerdict[] {
	const all = goal.criteria.map(
		(criterion): CriterionVerdict =>
			goal.lastVerdicts.get(criterion.id) ?? { id: criterion.id, verdict: "unknown", reason: "no verdict yet" },
	);
	const open = all.filter((verdict) => verdict.verdict !== "pass");
	return open.length > 0 ? open : all;
}

/** True when the goal is blocked on a stored desk decision. */
function waitsOnDecision(candidate: ActiveGoal | null): candidate is ActiveGoal {
	return (
		candidate !== null &&
		candidate.status === "blocked" &&
		candidate.decisionId !== undefined &&
		candidate.id !== undefined
	);
}

/** What the desk of a session needs from the session. Each one is synchronous. */
export interface DecisionDeskDeps {
	pi: Pick<ExtensionAPI, "sendMessage" | "getCommands">;
	/** The goal of the session now. */
	current: () => ActiveGoal | null;
	/** Drop a goal that another session took (`moved`) or that ended there (`ended`), with its notice. */
	drop: (ctx: ExtensionContext, lost: ActiveGoal, how: "moved" | "ended") => void;
	/** The user stopped the goal: the session holds no goal now. */
	onStop: (stopped: ActiveGoal) => void;
	/** Make a blocked goal active again, save first: the new budget of "Continue". */
	activate: (
		ctx: ExtensionContext,
		store: DeskStore,
		target: ActiveGoal,
		patch: GoalPatch,
		options: { failed: (reason: string) => string | undefined },
	) => SaveResult;
	continuations: Pick<Continuations<ActiveGoal>, "bump" | "send">;
	/** The desk store; a poll tick that cannot open it tries again at the next tick. */
	store: () => Promise<DeskStore>;
	/** Register the stop of the poll with the test reset; returns its removal. */
	onStoreReset: (stop: () => void) => () => void;
}

export interface DecisionDesk {
	/**
	 * Open the one desk decision of a goal that a limit stopped. A decision that
	 * is still open, or answered and not acted on yet, stays: a second stop
	 * opens no second decision and changes nothing in the desk.
	 */
	open(store: DeskStore, stopped: ActiveGoal, limit: LimitStopInfo): "opened" | "lost" | { error: string } | undefined;
	/**
	 * Close the desk decision `id` of a goal that ends: withdraw it as the agent.
	 * One that is already resolved is marked delivered, so the desk watcher never
	 * sends it.
	 */
	close(ctx: ExtensionContext, store: DeskStore, id: number | undefined): void;
	/** Start the poll when the current goal waits on a desk decision. One poll per session; the last `ctx` is used. */
	watch(ctx: ExtensionContext): void;
	/** Read the decision once now, when the current goal waits on one: the status shows a fresh state. */
	refresh(ctx: ExtensionContext): Promise<void>;
	/** Stop the poll. */
	stop(): void;
}

export function createDecisionDesk(deps: DecisionDeskDeps): DecisionDesk {
	const { pi, current: currentGoal, drop, onStop, activate, continuations } = deps;

	// The decision whose new budget could not be saved, so its notice comes once while the poll tries again.
	let continueFailedFor: number | undefined;

	// The poll of the desk decision that a stopped goal of this session waits on.
	let poll: ReturnType<typeof setInterval> | undefined;
	let pollCtx: ExtensionContext | undefined;
	let unregisterPoll: (() => void) | undefined;
	let polling = false;

	const stopPoll = () => {
		if (poll) clearInterval(poll);
		poll = undefined;
		pollCtx = undefined;
		unregisterPoll?.();
		unregisterPoll = undefined;
	};

	const watchDecision = (ctx: ExtensionContext) => {
		if (!waitsOnDecision(currentGoal())) return;
		pollCtx = ctx;
		if (poll) return;
		poll = setInterval(() => {
			// A tick never throws out of the timer: the next one tries again.
			if (pollCtx) pollDecision(pollCtx).catch(() => {});
		}, DECISION_POLL_MS);
		poll.unref?.();
		unregisterPoll = deps.onStoreReset(stopPoll);
	};

	/**
	 * Read the desk decision of the stopped goal and act on the answer. A read
	 * error is silent: the next tick tries again. A user's answer waits out its
	 * undo window. The decision is marked delivered, so the desk watcher never
	 * sends it: before the goal changes, or for a new budget after its save.
	 */
	const pollDecision = async (ctx: ExtensionContext): Promise<void> => {
		const current = currentGoal();
		if (!waitsOnDecision(current)) {
			stopPoll();
			return;
		}
		if (polling) return;
		polling = true;
		try {
			let store: DeskStore;
			try {
				store = await deps.store();
			} catch {
				return;
			}
			// A reset drops the goal and a load makes a new one, so this also covers a reset.
			if (currentGoal() !== current || !waitsOnDecision(current)) return;
			actOnDecision(ctx, store, current);
		} finally {
			polling = false;
		}
	};

	/** Add a fresh desk decision for a blocked goal and store its id on the goal, in one write. */
	const newDecision = (
		store: DeskStore,
		stopped: ActiveGoal,
		head: string,
		open: readonly CriterionVerdict[],
		context = decisionContext(stopped, head, open),
	): "opened" | "lost" | { error: string } => {
		const goalId = stopped.id;
		const owner = stopped.ownerSession;
		if (goalId === undefined || !owner) return "lost";
		let decision: Decision | undefined;
		try {
			decision = store.openGoalDecision(goalId, owner, {
				question: decisionQuestion(stopped),
				options: [...DECISION_OPTIONS],
				context,
				workstream: stopped.workstream,
				source: `pi:${owner}`,
			});
		} catch (error) {
			return { error: errorText(error) };
		}
		if (!decision) return "lost";
		stopped.decisionId = decision.id;
		return "opened";
	};

	const openDecision: DecisionDesk["open"] = (store, stopped, limit) => {
		const goalId = stopped.id;
		const owner = stopped.ownerSession;
		if (goalId === undefined || !owner) return undefined;
		const old = stopped.decisionId;
		if (old !== undefined) {
			let keep: boolean;
			try {
				keep = store.getDecision(old).status !== "withdrawn";
			} catch (error) {
				// Fail closed on a read error: a second decision is worse than none.
				keep = !isNotFound(error);
			}
			if (keep) return undefined;
		}
		const result = newDecision(store, stopped, limit.head, limit.open);
		if (result !== "opened") return result;
		// The withdrawn one it replaces: marked, so the desk watcher never sends it.
		if (old !== undefined) {
			try {
				store.markDelivered([old]);
			} catch {
				// best effort
			}
		}
		return "opened";
	};

	const closeDecision: DecisionDesk["close"] = (ctx, store, id) => {
		if (id === undefined) return;
		try {
			store.withdrawDecision(id, "agent");
			return;
		} catch (error) {
			if (!(error instanceof DeskError)) {
				notify(ctx, `Goal store failed, desk decision #${id} may still be open: ${errorText(error)}`, "warning");
				return;
			}
		}
		try {
			store.markDelivered([id]);
		} catch (error) {
			notify(ctx, `Goal store failed on desk decision #${id}: ${errorText(error)}`, "warning");
		}
	};

	/**
	 * Put a fresh desk decision in place of one that mono-goal does not act on.
	 * `context` is the old one when it can be trusted; else a new one is built.
	 * When the store refuses it, the goal waits on no decision: the poll stops,
	 * so the notice comes once.
	 */
	const replaceDecision = (
		ctx: ExtensionContext,
		store: DeskStore,
		current: ActiveGoal,
		id: number,
		what: string,
		context?: string,
	) => {
		const goalId = current.id;
		if (goalId === undefined) return;
		const head = stopHead(current.blockedReason);
		const open = stopVerdicts(current, []);
		const result = newDecision(store, current, head, open, context ?? decisionContext(current, head, open));
		if (result === "lost") {
			drop(ctx, current, "moved");
			return;
		}
		if (result !== "opened") {
			try {
				if (!store.saveCheck(goalId, current.ownerSession ?? "", [], { decisionId: null })) {
					drop(ctx, current, "moved");
					return;
				}
			} catch {
				// The next tick tries again.
				return;
			}
			delete current.decisionId;
			stopPoll();
			notify(
				ctx,
				`Goal stays blocked: desk decision #${id} ${what}. mono-goal could not open a new one: ${result.error}. Run /goal resume ${current.workstream} or set the goal again.`,
				"warning",
			);
			return;
		}
		notify(
			ctx,
			`Goal stays blocked: desk decision #${id} ${what}. ${
				hasDeskCommand(pi)
					? `Answer the new desk decision #${current.decisionId} with /desk.`
					: `Waiting on the new desk decision #${current.decisionId}. ${withoutDeskNote(current.workstream)}.`
			}`,
			"warning",
		);
	};

	const actOnDecision = (ctx: ExtensionContext, store: DeskStore, current: ActiveGoal) => {
		const goalId = current.id;
		const id = current.decisionId;
		if (goalId === undefined || id === undefined) return;
		let row: Goal;
		try {
			row = store.getGoal(goalId);
		} catch (error) {
			if (isNotFound(error)) drop(ctx, current, "ended");
			return;
		}
		if (row.ownerSession !== current.ownerSession) {
			drop(ctx, current, "moved");
			return;
		}
		if (row.status === "achieved" || row.status === "cleared") {
			drop(ctx, current, "ended");
			return;
		}
		if (row.decisionId !== id) {
			current.decisionId = row.decisionId;
			return;
		}
		let decision: Decision | undefined;
		try {
			decision = store.getDecision(id);
		} catch (error) {
			if (!isNotFound(error)) return;
		}
		// A decision that changed after mono-goal opened it is not acted on: it is
		// withdrawn, or marked delivered, and a fresh one takes its place.
		if (decision && (decision.revisedAt !== undefined || !sameOptions(decision.options))) {
			try {
				if (decision.status === "open") store.withdrawDecision(id, "agent");
				else store.markDelivered([id]);
			} catch {
				// Answered meanwhile, or a store error: the next tick reads it again.
				return;
			}
			replaceDecision(
				ctx,
				store,
				current,
				id,
				"was changed after mono-goal opened it, so mono-goal does not act on it",
			);
			return;
		}
		if (decision?.status === "open") return;
		if (decision && isUndoable(decision, store.now())) return;
		// Only the user can give a goal a new budget, or end it: an answer that an agent recorded is not acted on.
		if (decision?.status === "decided" && decision.answeredBy !== "user") {
			try {
				store.markDelivered([id]);
			} catch {
				return;
			}
			// Not changed since mono-goal wrote it: the fresh decision keeps its context.
			replaceDecision(
				ctx,
				store,
				current,
				id,
				"was answered by an agent; only the user can answer a goal decision",
				decision.context,
			);
			return;
		}
		/** One owner-guarded write; a store error is silent, so the next tick tries again. */
		const save = (patch: GoalPatch): SaveResult => {
			try {
				if (store.saveCheck(goalId, current.ownerSession ?? "", [], patch)) return "saved";
			} catch {
				return "failed";
			}
			drop(ctx, current, "moved");
			return "lost";
		};
		const answer = decision?.status === "decided" ? (decision.answer ?? "").trim() : undefined;
		// A new budget closes the decision only after its save; any other answer is marked delivered first.
		if (answer !== DECISION_CONTINUE) {
			try {
				if (decision) store.markDelivered([id]);
			} catch {
				return;
			}
		}
		if (answer === undefined) {
			if (save({ decisionId: null }) !== "saved") return;
			delete current.decisionId;
			stopPoll();
			const what = decision ? "was withdrawn" : "is gone";
			notify(
				ctx,
				`Goal stays blocked: its desk decision #${id} ${what}. Run /goal resume ${current.workstream} or set the goal again.`,
				"warning",
			);
			return;
		}
		if (answer === DECISION_STOP) {
			if (save({ status: "cleared", decisionId: null }) !== "saved") return;
			onStop(current);
			stopPoll();
			// The user ended the work of the stopped goal.
			withStore(ctx, store, (desk) => syncWorkstream(desk, current.workstream, "done"));
			notify(ctx, `Goal stopped by desk decision #${id}: ${current.title}`);
			return;
		}
		if (answer === DECISION_CONTINUE) {
			// A new budget: the counters that stop the loop start again, and the cost
			// limit counts from now. The continuation sent now is the first of it.
			const open = openVerdicts(current);
			const ids = open.map((verdict) => verdict.id);
			const attempts: Record<string, number> = {};
			for (const criterionId of ids) attempts[criterionId] = 1;
			const now = new Date().toISOString();
			const patch: GoalPatch = {
				continuations: 1,
				attempts,
				staleRuns: 0,
				lastFailed: null,
				costUsed: 0,
				costCheckedAt: now,
			};
			// The save comes first; a failed one leaves the goal blocked and the answer in place, so the next tick tries again.
			const saved = activate(ctx, store, current, patch, {
				failed: (reason) => {
					if (continueFailedFor === id) return undefined;
					continueFailedFor = id;
					return `Goal stays blocked, the goal store could not save the new budget of desk decision #${id}: ${reason}. mono-goal tries again.`;
				},
			});
			if (saved !== "saved") return;
			continueFailedFor = undefined;
			current.continuations = 1;
			current.attempts = attempts;
			current.staleRuns = 0;
			current.failing = undefined;
			current.costUsed = 0;
			current.costCheckedAt = now;
			stopPoll();
			continuations.bump();
			notify(ctx, `Goal continues with a new budget (desk decision #${id}): ${current.title}`);
			try {
				continuations.send(
					current,
					open.map((verdict) => ({ ...verdict, reason: clampReason(verdict.reason) })),
					`desk decision #${id}: ${DECISION_CONTINUE}`,
					"The user chose to continue the goal with a new budget.",
				);
			} catch (error) {
				notify(
					ctx,
					`Goal is active again (desk decision #${id}), but mono-goal could not send the continuation: ${errorText(error)}. Run /goal resume ${current.workstream}, then send a prompt.`,
					"warning",
				);
			}
			return;
		}
		// "Change the criteria", or a typed answer: only a new /goal can change them.
		if (save({ decisionId: null }) !== "saved") return;
		delete current.decisionId;
		stopPoll();
		const quoted = answer === DECISION_CHANGE ? "" : `: "${clampReason(answer)}"`;
		notify(
			ctx,
			`Goal stays blocked: the user wants to change the criteria (desk decision #${id})${quoted}. Set the goal again with /goal and the new criteria.`,
		);
		pi.sendMessage(
			{
				customType: GOAL_DECISION_MESSAGE_TYPE,
				content: `The user answered the desk decision on the stopped goal "${clampReason(current.title)}": change the criteria${quoted}. The goal stays blocked. Help the user write new criteria; the user sets them with /goal.`,
				display: true,
				details: { decision: id },
			},
			{ triggerTurn: false },
		);
	};

	return {
		open: openDecision,
		close: closeDecision,
		watch: watchDecision,
		async refresh(ctx) {
			if (waitsOnDecision(currentGoal())) await pollDecision(ctx).catch(() => {});
		},
		stop: stopPoll,
	};
}
