/**
 * The bridge between `ask_user_question` dialogs and the desk, for one
 * session's watcher. A dialog that can take an answer (its prompt event says
 * `answerable`) gets one desk decision per question. When the user has
 * answered all of them through `/desk` and the undo window has passed, the
 * answers go to the dialog on `rpiv:ask-user:answer`; the copies count as
 * delivered once the tool confirms with `rpiv:ask-user:answered`. Copies live
 * only as long as their dialog: when it closes, the ones it did not take are
 * deleted, and a copy whose dialog is gone (Pi was killed) is deleted when the
 * watcher loads.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Decision, DeskError, type DeskStore, isUndoable } from "@hs1n/mono-desk-store";
import {
	ASK_USER_ANSWER_CHANNEL,
	DIALOG_NOT_TAKEN_NOTICE,
	DIALOG_VIA,
	dialogDecision,
	dialogQuestions,
	formatDialogNotCopiedNotice,
} from "./dialog.js";

/** Ticks to wait for the tool to confirm it took the answers before giving up. */
export const DIALOG_ACK_TICKS = 2;

/** The question dialogs of one session. */
export interface DialogState {
	/** The session's desk source. */
	source: string;
	/** Open dialogs that have desk copies: tool call id → question count. */
	open: Map<string, number>;
	/** Dialogs sent the user's answers, until their tool confirms it took them: call → copies and ticks waited. */
	awaitingAck: Map<string, { ids: number[]; ticks: number }>;
	/** Calls whose tool confirmed it took the answers. */
	acked: Set<string>;
	/** Dialogs that closed in this run; a late prompt event for one gets no copies. */
	closed: Set<string>;
}

/** What a dialog step needs from its watcher. */
export interface DialogHost {
	/** Tell the user in this session. */
	warn(text: string): void;
	/** The desk changed here: update the footer now. */
	changed(): void;
}

export function newDialogState(source: string): DialogState {
	return { source, open: new Map(), awaitingAck: new Map(), acked: new Set(), closed: new Set() };
}

/** Whether a tick has dialog work: copies to watch or a confirmation to wait for. */
export function hasDialogWork(s: DialogState): boolean {
	return s.open.size > 0 || s.awaitingAck.size > 0;
}

/**
 * Put a copy of each question of dialog `call` on the desk. All or none: when
 * the desk refuses one (a cap), the others are dropped and the user is told;
 * any other error drops them too and is passed on.
 */
export function copyDialog(desk: DeskStore, s: DialogState, call: string, prompt: unknown, host: DialogHost): void {
	const questions = dialogQuestions(prompt);
	if (!questions || s.open.has(call) || s.closed.has(call)) return;
	try {
		for (const [index, q] of questions.entries()) desk.addDecision(dialogDecision(q, index, call, s.source));
	} catch (error) {
		try {
			desk.dropDialogDecisions(s.source, call);
		} catch {
			// Locked too: the copies are dropped when the dialog closes, or at the next load.
		}
		if (!(error instanceof DeskError)) throw error;
		host.warn(formatDialogNotCopiedNotice(error.message));
		return;
	}
	s.open.set(call, questions.length);
	host.changed();
}

/** `rpiv:ask-user:answered`: the tool of `call` took the answers it was sent. */
export function noteTaken(s: DialogState, data: unknown): void {
	const call = (data as { toolCallId?: unknown } | undefined)?.toolCallId;
	if (typeof call === "string" && s.awaitingAck.has(call)) s.acked.add(call);
}

/**
 * Send each open dialog whose copies the user has all answered through
 * `/desk`, past the undo window, its answers; then settle the confirmations:
 * delivered when the tool confirmed, dropped with a notice when it did not
 * after `DIALOG_ACK_TICKS` ticks. True while one waits, so the next tick looks again.
 */
export function answerDialogs(
	pi: ExtensionAPI,
	desk: DeskStore,
	s: DialogState,
	now: Date,
	holdMs: number,
	host: DialogHost,
): boolean {
	let held = false;
	for (const [call, count] of s.open) {
		const copies = desk.listDialogDecisions(s.source, call);
		if (copies.length !== count || copies.some((d) => d.status !== "decided")) continue;
		// Only answers the user gave through /desk answer a dialog: any process of
		// this user can write the file, and an agent's record is not the user's word.
		if (copies.some((d) => d.answeredBy !== "user")) continue;
		if (copies.some((d) => isUndoable(d, now, holdMs))) {
			held = true;
			continue;
		}
		s.open.delete(call);
		s.awaitingAck.set(call, { ids: copies.map((d) => d.id), ticks: 0 });
		pi.events.emit(ASK_USER_ANSWER_CHANNEL, {
			toolCallId: call,
			answers: copies.map((d) => ({ questionIndex: d.dialog?.index ?? -1, answer: d.answer ?? "" })),
			via: DIALOG_VIA,
		});
	}
	for (const [call, waiting] of s.awaitingAck) {
		if (s.acked.has(call)) {
			// Marked first: if the file is locked, the next tick tries again.
			desk.markDelivered(waiting.ids);
			s.awaitingAck.delete(call);
			s.acked.delete(call);
		} else if (++waiting.ticks > DIALOG_ACK_TICKS) {
			s.awaitingAck.delete(call);
			desk.dropDialogDecisions(s.source, call);
			host.warn(DIALOG_NOT_TAKEN_NOTICE);
			host.changed();
		} else held = true;
	}
	return held;
}

/**
 * Dialog `call` closed (every dialog when omitted, as at the end of a run).
 * The copies whose answers the tool confirmed are delivered first, so they
 * stay as a record; the rest are deleted.
 */
export function closeDialogs(desk: DeskStore, s: DialogState, call: string | undefined, host: DialogHost): void {
	const calls = call === undefined ? [...s.open.keys(), ...s.awaitingAck.keys()] : [call];
	if (call === undefined) s.closed.clear();
	else s.closed.add(call);
	let dropped = 0;
	for (const c of calls) {
		const waiting = s.awaitingAck.get(c);
		if (waiting && s.acked.has(c)) desk.markDelivered(waiting.ids);
		s.open.delete(c);
		s.awaitingAck.delete(c);
		s.acked.delete(c);
		dropped += desk.dropDialogDecisions(s.source, c);
	}
	if (dropped > 0) host.changed();
}

/**
 * At load, before anything is watched: delete this session's copies whose
 * dialog is not open in this process (Pi was killed with a dialog open).
 * Returns the decisions without them.
 */
export function dropOrphanCopies(desk: DeskStore, s: DialogState, decisions: readonly Decision[]): Decision[] {
	const orphans = new Set<string>();
	for (const d of decisions) {
		if (d.source === s.source && d.dialog && !s.open.has(d.dialog.call)) orphans.add(d.dialog.call);
	}
	for (const call of orphans) desk.dropDialogDecisions(s.source, call);
	return decisions.filter((d) => !(d.dialog && orphans.has(d.dialog.call)));
}
