/**
 * goal — the goal of a session in memory, and the small helpers that the
 * check, the desk decision and the continuation share. It imports no other
 * module of mono-goal except the types, so it makes no import cycle.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type AcceptedCommands, DeskError, type DeskStore, LIMITS, type WorkstreamStatus } from "@hs1n/mono-desk-store";
import type { GoalSnapshot } from "./command.js";
import type { Criterion } from "./criteria.js";
import type { CriterionVerdict } from "./judge.js";
import type { LimitName } from "./limits.js";

/** The result of a guarded write: saved, lost (another session owns the goal, or it is closed) or failed (a store error). */
export type SaveResult = "saved" | "lost" | "failed";

/** The goal of this session: the snapshot `describeGoal` shows, plus the criteria the check judges. */
export interface ActiveGoal extends GoalSnapshot {
	title: string;
	criteria: Criterion[];
	/** The last verdict of each criterion, from the judge or a command. It is the previous verdict at the next check. */
	lastVerdicts: Map<string, CriterionVerdict>;
	/** The last `pass` or `fail` of each criterion: a regression compares with it, so an `unknown` between does not hide one. */
	decided: Map<string, "pass" | "fail">;
	/** The commands the user accepted, and the folder they apply in. */
	acceptedCommands?: AcceptedCommands;
	workstream: string;
	/** The Pi session id that owns the goal in the store. */
	ownerSession?: string;
	/** The id of the stored goal; undefined when the store could not save it. */
	id?: number;
	costUsed: number;
	/** The newest session entry time already in `costUsed`. */
	costCheckedAt: string;
	maxAttempts: number;
	maxStaleRuns: number;
	attempts: Record<string, number>;
	staleRuns: number;
	/** The criteria the agent could fix that failed at the last full check; undefined before it. */
	failing?: string[];
	/** The limits that stopped the goal, in this session only. A defused continuation may lift some. */
	stopLimits?: LimitName[];
	/** The criteria the agent could fix that failed at the latest check, also one where the judge was skipped. In this session only. */
	latestFixable?: string[];
	/** The judge model (`provider/id`) taken when the goal was set; undefined: none was set. */
	judgeModel?: string;
	/** Stop at the first regression; taken when the goal was set. */
	stopOnRegression: boolean;
}

/** Longest judge reason passed on to the agent and the notices. */
const REASON_LIMIT = 200;

/** The judge's reason on one line, without control characters, at most `REASON_LIMIT` long. */
export function clampReason(reason: string): string {
	const line = reason
		.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	// By code point, so an emoji or other astral character is never split.
	const chars = Array.from(line);
	return chars.length > REASON_LIMIT ? `${chars.slice(0, REASON_LIMIT - 1).join("")}…` : line;
}

export function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui?.notify(message, type);
	} catch {
		// best effort: a failed notice must never break the session
	}
}

export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** True for the store's "not found" error: the row is gone, not locked. */
export function isNotFound(error: unknown): boolean {
	return error instanceof DeskError && error.message.endsWith("not found");
}

/** `text` cut to `max` UTF-16 units, as a store limit counts them, without splitting a surrogate pair. */
export function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	let cut = "";
	for (const char of text) {
		if (cut.length + char.length > max - 1) break;
		cut += char;
	}
	return `${cut}…`;
}

/** The label of a verdict: `regression` for a pass that now fails, else the verdict value. */
export function verdictLabel(verdict: CriterionVerdict): string {
	return verdict.regression ? "regression" : verdict.verdict;
}

/** One line for a criterion that did not pass: `c2 (fail): <reason>`. */
export function verdictLine(verdict: CriterionVerdict): string {
	return `${verdict.id} (${verdictLabel(verdict)}): ${verdict.reason}`;
}

/**
 * Set the workstream's status. A new workstream also gets `next`. No `source`
 * is written: a source would mark the session as the workstream's tracker.
 */
export function syncWorkstream(store: DeskStore, name: string, status: WorkstreamStatus, next?: string): void {
	let isNew = false;
	try {
		store.getWorkstream(name);
	} catch (error) {
		if (!(error instanceof DeskError && error.message.endsWith("not found"))) throw error;
		isNew = true;
	}
	const patch = isNew && next ? { status, next: clip(next, LIMITS.next) } : { status };
	store.upsertWorkstream(name, patch, { by: "agent" });
}

/** Run `write` on the store; a store error is a notice, never a failure. */
export function withStore(
	ctx: ExtensionContext,
	store: DeskStore | undefined,
	write: (store: DeskStore) => void,
): void {
	if (!store) return;
	try {
		write(store);
	} catch (error) {
		notify(ctx, `Goal store failed: ${errorText(error)}`, "warning");
	}
}

/** True only in the interactive terminal UI: a dialog there has a person to answer it. */
export function hasInteractiveUI(ctx: ExtensionContext): boolean {
	try {
		if (!ctx.hasUI) return false;
		return ctx.mode === undefined || ctx.mode === "tui";
	} catch {
		return false;
	}
}

/** The command of mono-desk that answers a desk decision. mono-goal does not import mono-desk. */
const DESK_COMMAND = "desk";

/**
 * True when an extension registered /desk in this session. Read at each
 * notice, not at load: the order of the extensions is not known then. A skill
 * or a prompt with that name does not answer a decision. A host that cannot
 * list its commands counts as one without /desk.
 */
export function hasDeskCommand(pi: Pick<ExtensionAPI, "getCommands">): boolean {
	try {
		return pi.getCommands().some((command) => command.source === "extension" && command.name === DESK_COMMAND);
	} catch {
		return false;
	}
}

export const movedMessage = (workstream: string) =>
	`Goal moved to another session (workstream ${workstream}). This session stops its checks.`;
export const endedMessage = (workstream: string) =>
	`Goal ended in another session (workstream ${workstream}). This session stops its checks.`;
