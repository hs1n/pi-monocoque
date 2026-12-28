/**
 * The answer watcher: one poll per foreground session.
 *
 * Each tick opens the shared desk connection, reports the session's open
 * decision count, keeps the footer and notices current, and checks for
 * answered decisions and wrap-up requests. When a decision this session raised
 * is resolved, it sends one follow-up that starts the next turn. The rest of
 * the package and the tests use only the small `watcher` object exported here.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Decision, DeskError, type DeskStore, isUndoable, UNDO_MS } from "@hs1n/mono-desk-store";
import { __setDeskPath, closeDesk, getDesk } from "./desk.js";
import {
	ASK_USER_ANSWER_CHANNEL,
	ASK_USER_ANSWERED_CHANNEL,
	ASK_USER_PROMPT_CHANNEL,
	DIALOG_NOT_TAKEN_NOTICE,
	DIALOG_VIA,
	dialogDecision,
	dialogQuestions,
	formatDialogNotCopiedNotice,
} from "./dialog.js";
import { __resetPresence, currentPresence, presenceTick } from "./presence.js";
import {
	formatFollowUp,
	formatFooter,
	formatNewDecisionNotice,
	formatNewDecisionsNotice,
	formatOverdueDecisionsNotice,
	formatOverdueNotice,
	formatQuestionsBack,
	formatRevisedNotice,
	formatUnsnoozedNotice,
	formatWrapPrompt,
	isSnoozed,
	sourceFor,
} from "./render.js";
import { ANSWER_MESSAGE_TYPE, QUESTION_MESSAGE_TYPE } from "./schema.js";

/** How often the watcher checks the desk file for another process's writes. */
export const WATCH_INTERVAL_MS = 3000;

/** The parts of `ctx.ui` the watcher uses: the footer and notices. */
export interface DeskUi {
	setStatus(key: string, text: string | undefined): void;
	notify(message: string, type?: "info" | "warning" | "error"): void;
	/** The TUI theme, for footer colours; absent in RPC and tests. */
	theme?: { fg(color: "warning" | "error" | "dim" | "muted", text: string): string };
}

/** The footer key, as in `ctx.ui.setStatus(FOOTER_KEY, …)`. */
const FOOTER_KEY = "desk";
/** The message that asks this session's agent to wrap up for the day. */
const WRAP_MESSAGE_TYPE = "desk-wrap";

/**
 * Ticks an idle session keeps a follow-up in flight before it counts as lost. A
 * send from an idle session starts a run at once; when that run cannot start, no
 * `agent_settled` comes.
 */
const IN_FLIGHT_IDLE_TICKS = 10;

interface WatcherState {
	/** Rings the terminal bell (BEL); set in the TUI only. */
	bell?: () => void;
	sessionId: string;
	ui?: DeskUi;
	/** False until the decisions this session raised earlier have been loaded. */
	loaded: boolean;
	/** Decisions this session raised that it has not got news on, by id. Kept until the news enters the conversation. */
	watched: Map<number, Decision>;
	/**
	 * Decisions in a follow-up that was sent but has not entered the conversation yet: Pi queues
	 * it while the agent runs. Not sent again while here; released when the run settles.
	 */
	inFlight: Set<number>;
	/** Questions back sent in a follow-up that has not entered the conversation yet: id → asked-at. */
	questionsInFlight: Map<number, string>;
	/** Ticks since the last follow-up was sent, while some are in flight. */
	inFlightTicks: number;
	/** Delivered decisions whose `markDelivered` failed; tried again on the next tick. */
	toMark: Set<number>;
	/** `ctx.isIdle`, when known: an idle session with a follow-up in flight lost it. */
	isIdle?: () => boolean;
	timer: ReturnType<typeof setInterval>;
	lastVersion?: number;
	/** A write from this process, which `PRAGMA data_version` does not report. */
	dirty: boolean;
	/** The newest wrap-up request already handled; requests from before start count as handled. */
	wrapSeen: string;
	/** Open decisions already known to this process, so each new one is announced once. */
	seen: Set<number>;
	/** Open decisions whose overdue was already announced, or that were overdue at start. */
	overdueSeen: Set<number>;
	/** The last revision seen of each open decision; a newer one from another session is announced. */
	revisedSeen: Map<number, string>;
	/** Decisions seen snoozed; each is announced once when its snooze runs out. */
	snoozedSeen: Set<number>;
	/** The footer text set last; undefined when cleared. */
	footer?: string;
	/** Question dialogs open in this session that have desk copies: tool call id → question count. */
	dialogs: Map<string, number>;
	/** Dialogs sent the user's answers, until their tool confirms it took them: call → copies and ticks waited. */
	awaitingAck: Map<string, { ids: number[]; ticks: number }>;
	/** Calls whose tool confirmed it took the answers, not yet handled. */
	acked: Set<string>;
	/** Dialogs that closed in this run; a late prompt event for one gets no copies. */
	closedDialogs: Set<string>;
	/** Removes the listeners on Pi's event bus. */
	unsubscribe: Array<() => void>;
}

/** The small lifecycle interface of the answer watcher. */
export interface Watcher {
	/** Watch the decisions `sessionId` raised. Replaces any earlier watcher. */
	start(pi: ExtensionAPI, sessionId: string, ui?: DeskUi, isIdle?: () => boolean, bell?: () => void): Promise<void>;
	/** Stop the current watcher and clear its footer. */
	stop(): void;
	/** Add a decision this session just raised. */
	watchDecision(sessionId: string, decision: Decision): void;
	/** Drop a decision this session resolved itself. */
	unwatchDecision(id: number): void;
	/**
	 * The user answers or withdraws a decision through `/desk`. The id stays
	 * watched: when this session raised it, its agent does not know yet, and this
	 * write does not change `data_version` here, so `dirty` makes the next tick
	 * look and send the follow-up.
	 */
	resolveAsUser(desk: DeskStore, id: number, resolution: { answer: string } | { withdraw: true }): Decision;
	/** Update this process's footer now, after a change the user made. */
	refresh(desk: DeskStore): void;
	/** `/desk` undo: open the decision again while the asking session was not told. */
	undoAsUser(desk: DeskStore, id: number): Decision;
	/** `message_end`: mark the decisions in a follow-up delivered when it enters the conversation. */
	onMessageEnd(message: unknown): Promise<void>;
	/** `agent_settled`: release queued follow-ups that did not arrive. */
	onSettled(): void;
	/** The dialog `call` closed (all of them when omitted): drop its copies the dialog did not take. */
	closeDialog(desk: DeskStore, call?: string): void;
}

let state: WatcherState | undefined;
/** How long a user's answer is held before delivery; a test hook shortens it. */
let undoHoldMs = UNDO_MS;

function markDirty(): void {
	if (state) state.dirty = true;
}

function watchDecision(sessionId: string, decision: Decision): void {
	if (state?.sessionId === sessionId) {
		state.watched.set(decision.id, decision);
		state.seen.add(decision.id);
	}
	markDirty();
}

function unwatchDecision(id: number): void {
	state?.watched.delete(id);
	markDirty();
}

function resolveAsUser(desk: DeskStore, id: number, resolution: { answer: string } | { withdraw: true }): Decision {
	const decision =
		"answer" in resolution ? desk.answerDecision(id, resolution.answer, "user") : desk.withdrawDecision(id, "user");
	return afterUserWrite(desk, decision);
}

function refresh(desk: DeskStore): void {
	markDirty();
	if (!state) return;
	try {
		refreshFooter(desk, state, desk.listDecisions());
	} catch {
		// The next tick tries again.
	}
}

function undoAsUser(desk: DeskStore, id: number): Decision {
	return afterUserWrite(desk, desk.reopenDecision(id));
}

/** The footer drops the count now, not on the next tick: the user just acted. */
function afterUserWrite(desk: DeskStore, decision: Decision): Decision {
	refresh(desk);
	return decision;
}

function stop(): void {
	if (state) {
		clearInterval(state.timer);
		for (const off of state.unsubscribe) off();
		if (state.footer !== undefined) state.ui?.setStatus(FOOTER_KEY, undefined);
	}
	state = undefined;
}

/**
 * One watcher tick: report decisions this session raised that were answered or
 * withdrawn. They are marked delivered only when the follow-up enters the
 * conversation (`onMessageEnd`): while the agent runs, Pi only queues it, and
 * Esc drops the queue.
 */
function checkAnswers(pi: ExtensionAPI, desk: DeskStore): void {
	const w = state;
	if (!w) return;
	if (w.toMark.size > 0) {
		desk.markDelivered([...w.toMark]);
		w.toMark.clear();
	}
	if (w.inFlight.size > 0 || w.questionsInFlight.size > 0) {
		w.inFlightTicks++;
		if (w.inFlightTicks >= IN_FLIGHT_IDLE_TICKS && w.isIdle?.()) releaseInFlight(w);
	}
	if (w.watched.size === 0 && w.dialogs.size === 0 && w.awaitingAck.size === 0) return;
	const version = desk.dataVersion();
	if (version === w.lastVersion && !w.dirty) return;
	const resolved: Decision[] = [];
	const questions: Decision[] = [];
	const done: number[] = [];
	const now = desk.now();
	// A user's answer waits out its undo window, so an undo never reaches the agent.
	let held = false;
	for (const id of w.watched.keys()) {
		if (w.inFlight.has(id)) continue;
		let current: Decision;
		try {
			current = desk.getDecision(id);
		} catch (error) {
			if (!(error instanceof DeskError)) throw error; // Locked: the next tick tries again.
			done.push(id); // Deleted.
			continue;
		}
		// A dialog copy reaches the agent through its dialog, below.
		if (current.dialog && w.dialogs.has(current.dialog.call)) continue;
		if (current.status === "open") {
			const at = current.askedBackAt;
			if (at !== undefined && current.askedBackDeliveredAt === undefined && w.questionsInFlight.get(id) !== at) {
				questions.push(current);
			}
			continue;
		}
		if (current.deliveredAt !== undefined) done.push(id);
		else if (isUndoable(current, now, undoHoldMs)) held = true;
		else resolved.push(current);
	}
	if (resolved.length > 0) {
		const ids = resolved.map((d) => d.id);
		for (const id of ids) w.inFlight.add(id);
		try {
			pi.sendMessage(
				{
					customType: ANSWER_MESSAGE_TYPE,
					content: formatFollowUp(resolved),
					display: true,
					// Only the ids: the details are saved in the session file, and the
					// raw records hold other sessions' ids and uncleaned text.
					details: { decisions: ids.map((id) => ({ id })) },
				},
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		} catch (error) {
			for (const id of ids) w.inFlight.delete(id);
			throw error;
		}
		w.inFlightTicks = 0;
	}
	if (questions.length > 0) {
		for (const d of questions) w.questionsInFlight.set(d.id, d.askedBackAt ?? "");
		try {
			pi.sendMessage(
				{
					customType: QUESTION_MESSAGE_TYPE,
					content: formatQuestionsBack(questions),
					display: true,
					details: { questions: questions.map((d) => ({ id: d.id, at: d.askedBackAt })) },
				},
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		} catch (error) {
			for (const d of questions) w.questionsInFlight.delete(d.id);
			throw error;
		}
		w.inFlightTicks = 0;
	}
	if (answerDialogs(pi, desk, w, now)) held = true;
	for (const id of done) w.watched.delete(id);
	w.lastVersion = version;
	// Nothing in the file changes when a hold ends: look again on the next tick.
	w.dirty = held;
}

/** Ticks to wait for the tool to confirm it took the answers before giving up. */
const DIALOG_ACK_TICKS = 2;

/**
 * Answer each open dialog whose desk copies are all answered by the user
 * through `/desk` and past their undo window, through the channel its tool
 * listens on. The copies are delivered once the tool confirms it took the
 * answers; without that, they are dropped and this session says to answer in
 * the dialog. True while one waits, so the next tick looks again.
 */
function answerDialogs(pi: ExtensionAPI, desk: DeskStore, w: WatcherState, now: Date): boolean {
	let held = false;
	const source = sourceFor(w.sessionId);
	for (const [call, count] of w.dialogs) {
		const copies = desk.listDialogDecisions(source, call);
		if (copies.length !== count || copies.some((d) => d.status !== "decided")) continue;
		// Only answers the user gave through /desk answer a dialog: any process of
		// this user can write the file, and an agent's record is not the user's word.
		if (copies.some((d) => d.answeredBy !== "user")) continue;
		if (copies.some((d) => isUndoable(d, now, undoHoldMs))) {
			held = true;
			continue;
		}
		w.dialogs.delete(call);
		w.awaitingAck.set(call, { ids: copies.map((d) => d.id), ticks: 0 });
		pi.events.emit(ASK_USER_ANSWER_CHANNEL, {
			toolCallId: call,
			answers: copies.map((d) => ({ questionIndex: d.dialog?.index ?? -1, answer: d.answer ?? "" })),
			via: DIALOG_VIA,
		});
	}
	for (const [call, waiting] of w.awaitingAck) {
		if (w.acked.delete(call)) {
			w.awaitingAck.delete(call);
			desk.markDelivered(waiting.ids);
		} else if (++waiting.ticks > DIALOG_ACK_TICKS) {
			w.awaitingAck.delete(call);
			desk.dropDialogDecisions(source, call);
			w.ui?.notify(DIALOG_NOT_TAKEN_NOTICE, "warning");
			refresh(desk);
		} else held = true;
	}
	return held;
}

/** `rpiv:ask-user:prompt`: copy the questions of a dialog that listens for an answer. */
async function dialogOpened(w: WatcherState, data: unknown): Promise<void> {
	const p = data as { toolCallId?: unknown; answerable?: unknown } | undefined;
	if (p?.answerable !== true || typeof p.toolCallId !== "string") return;
	const call = p.toolCallId;
	let desk: DeskStore;
	try {
		desk = await getDesk();
	} catch {
		return; // Not openable now: the dialog still works in this session.
	}
	if (state !== w || w.closedDialogs.has(call)) return;
	try {
		openDialog(desk, call, data);
	} catch {
		// Locked past the busy timeout: the dialog still works in this session.
	}
}

/**
 * Put a copy of each question of dialog `call` on the desk. All or none: when
 * the desk refuses one (a cap), the others are dropped and the user is told.
 */
function openDialog(desk: DeskStore, call: string, args: unknown): void {
	const w = state;
	const questions = dialogQuestions(args);
	if (!w || !questions || w.dialogs.has(call)) return;
	const source = sourceFor(w.sessionId);
	try {
		for (const [index, q] of questions.entries()) desk.addDecision(dialogDecision(q, index, call, source));
	} catch (error) {
		if (!(error instanceof DeskError)) throw error;
		desk.dropDialogDecisions(source, call);
		w.ui?.notify(formatDialogNotCopiedNotice(error.message), "warning");
		return;
	}
	w.dialogs.set(call, questions.length);
	refresh(desk);
}

function closeDialog(desk: DeskStore, call?: string): void {
	const w = state;
	if (!w) return;
	const calls = call === undefined ? [...w.dialogs.keys(), ...w.awaitingAck.keys()] : [call];
	if (call === undefined) w.closedDialogs.clear();
	else w.closedDialogs.add(call);
	const source = sourceFor(w.sessionId);
	let dropped = 0;
	for (const c of calls) {
		w.dialogs.delete(c);
		w.awaitingAck.delete(c);
		w.acked.delete(c);
		dropped += desk.dropDialogDecisions(source, c);
	}
	if (dropped > 0) refresh(desk);
}

/** The decision ids in a `mono-desk-answer` message, or undefined for any other message. */
function answerIds(message: unknown): number[] | undefined {
	const m = message as { role?: unknown; customType?: unknown; details?: { decisions?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== ANSWER_MESSAGE_TYPE) return undefined;
	const decisions = m.details?.decisions;
	if (!Array.isArray(decisions)) return [];
	return decisions.map((d) => (d as { id?: unknown })?.id).filter((id): id is number => Number.isInteger(id));
}

/**
 * `message_end`: a follow-up with answers entered the conversation. Mark its
 * decisions delivered and stop watching them. When the mark fails (a locked
 * file), the next tick tries again; the follow-up is not sent again.
 */
/** The questions back in a `mono-desk-question` message, or undefined for any other message. */
function questionsBack(message: unknown): Array<{ id: number; at: string }> | undefined {
	const m = message as { role?: unknown; customType?: unknown; details?: { questions?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== QUESTION_MESSAGE_TYPE) return undefined;
	const questions = m.details?.questions;
	if (!Array.isArray(questions)) return [];
	return questions.flatMap((q) => {
		const { id, at } = (q ?? {}) as { id?: unknown; at?: unknown };
		return Number.isInteger(id) && typeof at === "string" ? [{ id: id as number, at }] : [];
	});
}

async function answerDelivered(message: unknown): Promise<void> {
	const questions = questionsBack(message);
	if (questions) {
		for (const q of questions) state?.questionsInFlight.delete(q.id);
		try {
			const desk = await getDesk();
			for (const q of questions) desk.markAskedBackDelivered(q.id, q.at);
		} catch {
			// Not marked: the next tick sends the question again.
		}
		return;
	}
	const ids = answerIds(message);
	if (!ids || ids.length === 0) return;
	const w = state;
	if (w) {
		for (const id of ids) {
			w.inFlight.delete(id);
			w.watched.delete(id);
		}
	}
	try {
		(await getDesk()).markDelivered(ids);
	} catch {
		if (w && state === w) for (const id of ids) w.toMark.add(id);
	}
}

function releaseInFlight(w: WatcherState): void {
	w.inFlight.clear();
	w.questionsInFlight.clear();
	w.inFlightTicks = 0;
	w.dirty = true;
}

/**
 * `agent_settled`: the run is over, so each queued follow-up entered the
 * conversation or was dropped (Esc clears the queue). Release the ones that did
 * not arrive, so the next tick sends them again. Not on `agent_end`: a retry, a
 * compaction or a queued message can start another run after it.
 */
function answersSettled(): void {
	if (state && (state.inFlight.size > 0 || state.questionsInFlight.size > 0)) releaseInFlight(state);
}

/**
 * Keep the footer current, and announce, once per process, each decision that
 * another session raised after this one started, and each that turns overdue.
 */
/** Set the footer from the desk as it is now; a no-op when it did not change. */
function refreshFooter(desk: DeskStore, w: WatcherState, open: readonly Decision[]): void {
	if (!w.ui) return;
	const footer = formatFooter({
		open,
		live: desk.listSessions(),
		workstreams: desk.listWorkstreams(),
		sessionId: w.sessionId,
		now: desk.now().toISOString(),
		paint: w.ui.theme ? (color, text) => w.ui?.theme?.fg(color, text) ?? text : undefined,
	});
	if (footer !== w.footer) {
		w.ui.setStatus(FOOTER_KEY, footer);
		w.footer = footer;
	}
}

function checkFooter(desk: DeskStore, w: WatcherState, open: readonly Decision[]): void {
	if (!w.ui) return;
	const now = desk.now().toISOString();
	refreshFooter(desk, w, open);
	const source = sourceFor(w.sessionId);
	const fresh: Decision[] = [];
	const overdue: Decision[] = [];
	let bellUpTo: string | undefined;
	for (const d of open) {
		if (!w.seen.has(d.id)) {
			w.seen.add(d.id);
			if (bellUpTo === undefined || d.createdAt > bellUpTo) bellUpTo = d.createdAt;
			// One notice for a decision that is overdue when first seen.
			if (d.dueAt !== undefined && d.dueAt < now) w.overdueSeen.add(d.id);
			if (d.source !== source) fresh.push(d);
		}
		// A snoozed one is announced when it comes back, not while the user put it off.
		if (d.dueAt !== undefined && d.dueAt < now && !w.overdueSeen.has(d.id) && !isSnoozed(d, now)) {
			w.overdueSeen.add(d.id);
			overdue.push(d);
		}
	}
	// One ring per new decision across all sessions, unless the user made the desk quiet.
	if (w.bell && bellUpTo !== undefined && desk.getMark("quiet") === undefined && desk.claimBell(bellUpTo)) w.bell();
	// A burst (another session raising many at once) is one notice, not a toast each.
	if (fresh.length > NOTICE_BURST) w.ui.notify(formatNewDecisionsNotice(fresh.length), "info");
	else for (const d of fresh) w.ui.notify(formatNewDecisionNotice(desk, d, w.sessionId), "info");
	if (overdue.length > NOTICE_BURST) w.ui.notify(formatOverdueDecisionsNotice(overdue.length), "warning");
	else for (const d of overdue) w.ui.notify(formatOverdueNotice(d), "warning");
	// A revision from the asker, usually its reply to the user's question back.
	for (const d of open) {
		if (d.revisedAt === undefined || w.revisedSeen.get(d.id) === d.revisedAt) continue;
		w.revisedSeen.set(d.id, d.revisedAt);
		if (d.source !== source) w.ui.notify(formatRevisedNotice(desk, d, w.sessionId), "info");
	}
	// Back from a snooze that ran out (one woken with `s` has no snooze time left to run out).
	for (const d of open) {
		if (isSnoozed(d, now)) w.snoozedSeen.add(d.id);
		else if (w.snoozedSeen.delete(d.id) && d.snoozedUntil !== undefined)
			w.ui.notify(formatUnsnoozedNotice(d), "info");
	}
}

/** More notices than this in one tick become one summary notice. */
const NOTICE_BURST = 2;

/**
 * Ask the agent to wrap up when the user requested it after the last request
 * this session handled. The request is a mark on the desk, so one `/desk wrap`
 * reaches every running session.
 */
function checkWrap(pi: ExtensionAPI, desk: DeskStore, w: WatcherState, open: readonly Decision[]): void {
	const at = desk.getMark("wrap");
	if (at === undefined || at <= w.wrapSeen) return;
	// No presence (no UI, as in `pi -p`): no role for the workstream, and nobody to wrap up for.
	const role = currentPresence()?.role;
	if (role === undefined) {
		w.wrapSeen = at;
		return;
	}
	const mine = open.filter((d) => d.source === sourceFor(w.sessionId)).length;
	pi.sendMessage(
		{ customType: WRAP_MESSAGE_TYPE, content: formatWrapPrompt(role, mine), display: true, details: { at } },
		{ triggerTurn: true, deliverAs: "followUp" },
	);
	// Only after the send: a throw keeps the request for the next tick.
	w.wrapSeen = at;
}

/**
 * Load what this session raised before this process started: its open
 * decisions, and the resolved ones it never got news on (answered while it was
 * not running). Match on the session id only. Decisions open now count as seen,
 * so only new ones are announced, and overdue ones now count as announced.
 */
function loadWatched(w: WatcherState, desk: DeskStore, open: readonly Decision[]): void {
	const source = sourceFor(w.sessionId);
	for (const d of [...open, ...desk.listUndelivered(source)]) {
		if (d.source === source && !w.watched.has(d.id)) w.watched.set(d.id, d);
	}
	const now = desk.now().toISOString();
	for (const d of open) {
		w.seen.add(d.id);
		if (d.dueAt !== undefined && d.dueAt < now) w.overdueSeen.add(d.id);
		if (d.revisedAt) w.revisedSeen.set(d.id, d.revisedAt);
	}
	w.loaded = true;
	w.dirty = true;
}

/**
 * One timer tick. The desk is fetched each time, so a failed or reopened
 * connection recovers. The tick inside `session_start` (`first`) sends no
 * message: the follow-ups wait for the next tick, after the session has started.
 */
async function tick(pi: ExtensionAPI, w: WatcherState, first = false): Promise<void> {
	let desk: DeskStore;
	try {
		desk = await getDesk();
	} catch {
		return; // Not openable now (locked, old Node); the next tick tries again.
	}
	if (state !== w) return;
	try {
		const open = desk.listDecisions();
		if (!w.loaded) loadWatched(w, desk, open);
		const source = sourceFor(w.sessionId);
		try {
			presenceTick(desk, open.filter((d) => d.source === source).length);
		} catch {
			// Presence is best effort: a row it cannot write (a cwd over the
			// store's limit) must not stop answers, the footer or wrap requests.
		}
		checkFooter(desk, w, open);
		if (first) return;
		checkAnswers(pi, desk);
		checkWrap(pi, desk, w, open);
	} catch {
		// The file can be locked past the busy timeout; the next tick tries again.
	}
}

/**
 * Watch the decisions `sessionId` raised. Replaces any earlier watcher: one
 * foreground session per process. The desk is opened lazily on each tick, so a
 * desk that cannot be opened at start is picked up once it can. `ui`, when the
 * session has one, gets the footer and the notices. `isIdle` lets the watcher
 * see a follow-up that an idle session did not take.
 */
async function start(
	pi: ExtensionAPI,
	sessionId: string,
	ui?: DeskUi,
	isIdle?: () => boolean,
	bell?: () => void,
): Promise<void> {
	stop();
	if (!sessionId) return;
	const w: WatcherState = {
		sessionId,
		ui,
		bell,
		loaded: false,
		watched: new Map(),
		inFlight: new Set(),
		questionsInFlight: new Map(),
		inFlightTicks: 0,
		toMark: new Set(),
		isIdle,
		timer: setInterval(() => void tick(pi, w), WATCH_INTERVAL_MS),
		dirty: false,
		wrapSeen: new Date().toISOString(),
		seen: new Set(),
		overdueSeen: new Set(),
		snoozedSeen: new Set(),
		revisedSeen: new Map(),
		dialogs: new Map(),
		awaitingAck: new Map(),
		acked: new Set(),
		closedDialogs: new Set(),
		unsubscribe: [],
	};
	w.timer.unref?.();
	state = w;
	w.unsubscribe.push(
		pi.events.on(ASK_USER_PROMPT_CHANNEL, (data) => void dialogOpened(w, data)),
		pi.events.on(ASK_USER_ANSWERED_CHANNEL, (data) => {
			const call = (data as { toolCallId?: unknown } | undefined)?.toolCallId;
			if (typeof call === "string" && w.awaitingAck.has(call)) w.acked.add(call);
		}),
	);
	await tick(pi, w, true);
}

/** The module-level watcher. This object is the whole lifecycle interface. */
export const watcher: Watcher = {
	start,
	stop,
	watchDecision,
	unwatchDecision,
	resolveAsUser,
	undoAsUser,
	refresh,
	onMessageEnd: answerDelivered,
	onSettled: answersSettled,
	closeDialog,
};

/** Test hook: reset the shared desk connection, the watcher and presence. */
export async function __resetDesk(path?: string): Promise<void> {
	await closeDesk();
	__setDeskPath(path);
	stop();
	__resetPresence();
	undoHoldMs = UNDO_MS;
}

/** Test hook: deliver a user's answer after `ms` instead of the undo window. */
export function __setUndoHold(ms: number): void {
	undoHoldMs = ms;
}
