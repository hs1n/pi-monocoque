/**
 * turn — the text of one loop turn, and the next delay of a self-paced loop.
 * Pure: no Pi API, no timer.
 */

import { clockTime, formatDelay } from "./parse.js";

export const LOOP_MESSAGE_TYPE = "mono-loop";
export const LOOP_NEXT_TOOL = "loop_next";
/** The hidden note after a compaction that a loop runs in this session. */
export const LOOP_REMINDER_MESSAGE_TYPE = "mono-loop-reminder";

/** The shortest and the longest delay that `loop_next` can ask for, in seconds. */
export const MIN_NEXT_SECONDS = 60;
export const MAX_NEXT_SECONDS = 3600;

/** The delay after a self-paced run that did not call `loop_next`, in seconds. */
export const DEFAULT_NEXT_SECONDS = 1200;

/** Noop turns in a row from which the next delay is doubled. */
export const NOOP_STREAK = 3;

/** One `loop_next` call, as the tool recorded it. The last call of a run wins. */
export interface NextRequest {
	delaySeconds: number;
	reason: string;
	stop: boolean;
	noop: boolean;
}

/** `seconds` in [60, 3600]; a value that is not a finite number gives the default. */
export function clampNextSeconds(seconds: number): number {
	if (!Number.isFinite(seconds)) return DEFAULT_NEXT_SECONDS;
	return Math.min(MAX_NEXT_SECONDS, Math.max(MIN_NEXT_SECONDS, Math.round(seconds)));
}

export interface NextDelay {
	delaySeconds: number;
	/** The noop turns in a row after this run. */
	noopStreak: number;
	/** True when the run did not call `loop_next`. */
	missed: boolean;
}

/**
 * The delay before the next self-paced turn. No call gives the default and
 * resets the noop streak. From the third noop turn in a row, the delay is
 * two times the request, at most 3600 s. A turn that is not a noop resets the streak.
 */
export function nextSelfPacedDelay(request: NextRequest | undefined, noopStreak: number): NextDelay {
	if (!request) return { delaySeconds: DEFAULT_NEXT_SECONDS, noopStreak: 0, missed: true };
	const asked = clampNextSeconds(request.delaySeconds);
	if (!request.noop) return { delaySeconds: asked, noopStreak: 0, missed: false };
	const streak = noopStreak + 1;
	const delaySeconds = streak >= NOOP_STREAK ? Math.min(MAX_NEXT_SECONDS, asked * 2) : asked;
	return { delaySeconds, noopStreak: streak, missed: false };
}

export interface TurnText {
	prompt: string;
	turn: number;
	maxTurns: number;
	startedAt: number;
	selfPaced: boolean;
	/** True when the last self-paced run did not call `loop_next`. */
	missed?: boolean;
}

const SELF_PACED_RULE = `This loop is self-paced. Before you finish this turn, call ${LOOP_NEXT_TOOL} once. Set delaySeconds (${MIN_NEXT_SECONDS} to ${MAX_NEXT_SECONDS}) to the wait before the next turn, and give a short reason. Set noop: true when nothing changed since the last turn. Set stop: true when the loop has no more work; the reason goes to the user. Without a call, the next turn comes after ${DEFAULT_NEXT_SECONDS} s.`;

const MISSED_NOTE = `Your last loop turn did not call ${LOOP_NEXT_TOOL}, so the loop waited ${DEFAULT_NEXT_SECONDS} s.`;

/** The content of one loop turn: one header line, the user's prompt, and the self-paced rule. */
export function turnContent(text: TurnText): string {
	const header = `Loop turn ${text.turn} of at most ${text.maxTurns}. Started by /loop at ${clockTime(text.startedAt)}.`;
	const parts = [header, text.prompt];
	if (text.selfPaced) parts.push(text.missed ? `${MISSED_NOTE} ${SELF_PACED_RULE}` : SELF_PACED_RULE);
	return parts.join("\n\n");
}

/** The text that follows a loop turn that no longer applies. */
export const SUPERSEDED_TEXT =
	"The loop turn just above no longer applies: the loop was stopped or replaced since it was sent. Do not act on it. Reply with one short line.";

export interface ReminderText {
	prompt: string;
	/** Absent for a self-paced loop. */
	intervalSeconds?: number;
	/** The loop turns sent. */
	turn: number;
	maxTurns: number;
	paused: boolean;
}

/**
 * The hidden note for the first run after a compaction that is not a loop turn.
 * It says that a loop runs, and that this run must not do the loop's work.
 */
export function reminderText(text: ReminderText): string {
	const mode = text.intervalSeconds === undefined ? "self-paced" : `every ${formatDelay(text.intervalSeconds)}`;
	const state = text.paused ? " The loop is paused." : "";
	return [
		`A /loop runs in this session (${mode}). It sent turn ${text.turn} of at most ${text.maxTurns}.${state} Each loop turn sends this prompt:`,
		text.prompt,
		`This note is information only. In this run, do not do the loop prompt and do not call ${LOOP_NEXT_TOOL}.`,
	].join("\n\n");
}
