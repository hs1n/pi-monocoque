/**
 * limits — the pure stop rules of a goal check: which autonomy limits hold,
 * in stop order, and the counters the check leaves. Also the revive rule of
 * a defused continuation. No store, no Pi API, no clock.
 */

import { LIMITS } from "@hs1n/mono-desk-store";
import { formatUsd } from "./command.js";

/** The autonomy limits, in stop order: the first one that holds names the stop. */
export type LimitName = "regression" | "cost" | "attempts" | "no progress" | "continuations";

/** A limit that holds at a check: its name and the reason the user sees. */
export interface LimitStop {
	name: LimitName;
	reason: string;
}

export const LIMIT_ORDER: readonly LimitName[] = ["regression", "cost", "attempts", "no progress", "continuations"];

/** The fields of a goal that the stop rules read. */
export interface LimitGoal {
	maxTurns: number;
	continuations: number;
	costUsed: number;
	/** Absent: no cost limit. */
	maxCostUsd?: number;
	maxAttempts: number;
	maxStaleRuns: number;
	attempts: Readonly<Record<string, number>>;
	staleRuns: number;
	/** The criteria the agent could fix that failed at the last full check; undefined before it. */
	failing?: readonly string[];
	/** The criteria the agent could fix that failed at the latest check, also one where the judge was skipped. */
	latestFixable?: readonly string[];
	/** Stop at the first regression; taken when the goal was set. */
	stopOnRegression: boolean;
}

/** The fields of a verdict that the stop rules read. */
export interface LimitVerdict {
	id: string;
	verdict: "pass" | "fail" | "unknown";
	/** A pass that now fails. */
	regression?: boolean;
	/** Only the user can change it. */
	needsUser?: boolean;
}

/**
 * How the judge did at this check. `failed`: the call failed, so `verdicts`
 * are the command verdicts only. `skipped`: the judge did not run, so its
 * criteria have no verdict. `ran`: a full check (also one with no judgment criterion).
 */
export interface StopOptions {
	judge: "failed" | "skipped" | "ran";
}

/** The counters a check leaves on the goal. */
export interface StopCounters {
	staleRuns: number;
	failing?: string[];
	latestFixable?: string[];
}

/** The ids among `ids` that already had `maxAttempts` continuations that named them. */
export function attemptsSpent(goal: Pick<LimitGoal, "attempts" | "maxAttempts">, ids: readonly string[]): string[] {
	return ids.filter((id) => (goal.attempts[id] ?? 0) >= goal.maxAttempts);
}

/** The cost stop, when the goal has a cost limit and reached it. */
export function costStop(goal: Pick<LimitGoal, "costUsed" | "maxCostUsd">): LimitStop | undefined {
	if (goal.maxCostUsd === undefined || goal.costUsed < goal.maxCostUsd) return undefined;
	return {
		name: "cost",
		reason: `cost limit reached: ${formatUsd(goal.costUsed)} of ${formatUsd(goal.maxCostUsd)}`,
	};
}

/** The regression stop, when regressions stop the loop and a verdict is one. */
export function regressionStop(verdicts: readonly LimitVerdict[], stopOnRegression: boolean): LimitStop | undefined {
	const ids = verdicts.filter((verdict) => verdict.regression).map((verdict) => verdict.id);
	if (!stopOnRegression || ids.length === 0) return undefined;
	return { name: "regression", reason: `regression: ${ids.join(", ")} passed before and now fails` };
}

/** The blocked reason of a stop: the first limit, the other limits that hold, then the open criteria. */
export function limitReason(stops: readonly LimitStop[], open: string): string {
	const sorted = [...stops].sort((a, b) => LIMIT_ORDER.indexOf(a.name) - LIMIT_ORDER.indexOf(b.name));
	const [first, ...others] = sorted;
	const also = others.length > 0 ? ` (also: ${others.map((stop) => stop.name).join(", ")})` : "";
	return open ? `${first.reason}${also}. Open: ${open}` : `${first.reason}${also}`;
}

function copied(ids: readonly string[] | undefined): string[] | undefined {
	return ids === undefined ? undefined : [...ids];
}

/**
 * The limits that hold at a check of a goal that is not achieved, in stop
 * order, and the counters the check leaves. The goal is not changed.
 *
 * - Judge failed: only the regression of a command and the cost apply; the counters stay.
 * - Judge skipped and nothing the agent can fix failed: only the cost applies.
 * - Full check and nothing the agent can fix failed: no limit (the goal blocks for
 *   the user), and the next full check is a new base for no progress.
 * - Else every limit applies; no progress counts only at a full check.
 */
export function evaluateStops(
	goal: LimitGoal,
	verdicts: readonly LimitVerdict[],
	options: StopOptions,
): { stops: LimitStop[]; counters: StopCounters } {
	const kept: StopCounters = {
		staleRuns: goal.staleRuns,
		failing: copied(goal.failing),
		latestFixable: copied(goal.latestFixable),
	};
	const only = (stops: Array<LimitStop | undefined>) => stops.filter((stop): stop is LimitStop => stop !== undefined);
	if (options.judge === "failed") {
		return { stops: only([regressionStop(verdicts, goal.stopOnRegression), costStop(goal)]), counters: kept };
	}
	const fixableIds = verdicts
		.filter((verdict) => verdict.verdict !== "pass" && !verdict.needsUser)
		.map((verdict) => verdict.id);
	if (fixableIds.length === 0) {
		if (options.judge === "skipped") {
			return { stops: only([costStop(goal)]), counters: { ...kept, latestFixable: [] } };
		}
		return { stops: [], counters: { ...kept, staleRuns: 0, failing: undefined } };
	}
	const counters: StopCounters = { ...kept, latestFixable: fixableIds };
	// No progress: the failed criteria did not get fewer than at the last full
	// check. The first full check is the base. A check without the judge has
	// only part of the verdicts, so it does not count.
	if (options.judge === "ran") {
		const before = goal.failing;
		counters.staleRuns =
			before !== undefined && fixableIds.length >= before.length
				? Math.min(goal.staleRuns + 1, LIMITS.maxStaleRuns)
				: 0;
		counters.failing = [...fixableIds];
	}
	const spentIds = attemptsSpent(goal, fixableIds);
	const stops = only([
		regressionStop(verdicts, goal.stopOnRegression),
		costStop(goal),
		spentIds.length > 0
			? {
					name: "attempts",
					reason: `attempt limit reached: ${spentIds.join(", ")} still ${spentIds.length === 1 ? "fails" : "fail"} after ${goal.maxAttempts} ${goal.maxAttempts === 1 ? "continuation" : "continuations"} that named ${spentIds.length === 1 ? "it" : "them"}`,
				}
			: undefined,
		options.judge === "ran" && counters.staleRuns >= goal.maxStaleRuns
			? {
					name: "no progress",
					reason: `no progress: the failed criteria did not get fewer in ${counters.staleRuns} ${counters.staleRuns === 1 ? "check" : "checks"}`,
				}
			: undefined,
		goal.continuations >= goal.maxTurns
			? {
					name: "continuations",
					reason: `continuation limit reached: ${goal.continuations} of ${goal.maxTurns}`,
				}
			: undefined,
	]);
	return { stops, counters };
}

/** The fields of a blocked goal that the revive rule reads. */
export interface ReviveGoal extends Pick<LimitGoal, "attempts" | "maxAttempts" | "continuations" | "maxTurns"> {
	status: "active" | "blocked";
	/** The limits that stopped the goal, in this session only. */
	stopLimits?: readonly LimitName[];
	failing?: readonly string[];
	latestFixable?: readonly string[];
}

/**
 * A goal that a defused continuation gave its count back to becomes active
 * again only when the attempts or the continuation limit alone stopped it,
 * and the give-back lifts both. Any other stop, and a block for the user, stays.
 */
export function canRevive(goal: ReviveGoal): boolean {
	return (
		goal.status === "blocked" &&
		goal.stopLimits !== undefined &&
		goal.stopLimits.every((name) => name === "attempts" || name === "continuations") &&
		attemptsSpent(goal, goal.latestFixable ?? goal.failing ?? []).length === 0 &&
		goal.continuations < goal.maxTurns
	);
}
