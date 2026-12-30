/**
 * The answer watcher: one poll per foreground session.
 *
 * Each tick opens the shared desk connection, reports the session's open
 * decision count, keeps the footer and notices current, and checks for
 * answered decisions, questions back and wrap-up requests. When a decision this
 * session raised is resolved, it asks the turn scheduler (@hs1n/mono-turn-kit)
 * for one follow-up that starts the next turn; a question back from the user,
 * workstream news and a wrap-up prompt go the same way. Each item has its own
 * request key, so two answers never replace each other. The copies of an open
 * question dialog are kept in `dialog-watch.ts`. The rest of the package and
 * the tests use only the small `watcher` object exported here.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	type Decision,
	DeskError,
	type DeskStore,
	isUndoable,
	schemaTooNew,
	UNDO_MS,
	type Workstream,
} from "@hs1n/mono-desk-store";
import { type TurnScheduler, turnScheduler } from "@hs1n/mono-turn-kit";
import { __setDeskPath, closeDesk, deskFilePath, getDesk } from "./desk.js";
import { ASK_USER_ANSWERED_CHANNEL, ASK_USER_PROMPT_CHANNEL } from "./dialog.js";
import {
	answerDialogs,
	closeDialogs,
	copyDialog,
	type DialogHost,
	type DialogState,
	dropOrphanCopies,
	newDialogState,
	noteTaken,
} from "./dialog-watch.js";
import { __resetPresence, currentPresence, presenceTick } from "./presence.js";
import {
	editText,
	formatFollowUp,
	formatFooter,
	formatNewDecisionNotice,
	formatNewDecisionsNotice,
	formatOverdueDecisionsNotice,
	formatOverdueNotice,
	formatQuestionsBack,
	formatRevisedNotice,
	formatSchemaTooNewNotice,
	formatUnsnoozedNotice,
	formatWorkstreamNews,
	formatWorkstreamReplyNotice,
	formatWrapPrompt,
	isSnoozed,
	sourceFor,
	withoutWayIn,
} from "./render.js";
import { ANSWER_MESSAGE_TYPE, QUESTION_MESSAGE_TYPE, WORKSTREAM_MESSAGE_TYPE } from "./schema.js";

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
export const WRAP_MESSAGE_TYPE = "desk-wrap";

/**
 * Ticks an idle session keeps a sent follow-up in flight before it counts as lost.
 * A send from an idle session starts a run at once; when that run cannot start, no
 * `agent_settled` comes. A follow-up that still waits in the turn scheduler is not
 * sent yet, so it does not count.
 */
const IN_FLIGHT_IDLE_TICKS = 10;

/** More notices than this in one tick become one summary notice. */
const NOTICE_BURST = 2;

/** What one scheduler request carries: `track` marks its items in flight, `untrack` releases them. */
interface Requested {
	track: () => void;
	untrack: () => void;
}

interface WatcherState {
	/** Rings the terminal bell (BEL); set in the TUI only. */
	bell?: () => void;
	sessionId: string;
	/** `sourceFor(sessionId)`: what this session's decisions carry. */
	source: string;
	ui?: DeskUi;
	/** False until the decisions this session raised earlier have been loaded. */
	loaded: boolean;
	/** Decisions this session raised that it has not got news on, by id. Kept until the news enters the conversation. */
	watched: Map<number, Decision>;
	/**
	 * Decisions in a follow-up that was asked for but has not entered the conversation yet: the
	 * request waits in the turn scheduler, or Pi holds the sent message. Not asked for again while
	 * here; released when the run settles, if the scheduler sent it.
	 */
	inFlight: Set<number>;
	/** Questions back sent in a follow-up that has not entered the conversation yet: id → asked-at. */
	questionsInFlight: Map<number, string>;
	/** Workstreams (lower-case names) whose news was sent and has not entered the conversation yet. */
	workstreamsInFlight: Set<string>;
	/** Ticks in a row with a follow-up that left the scheduler queue and did not arrive. */
	inFlightTicks: number;
	/** The scheduler requests of this watcher that did not arrive yet, by key. */
	requested: Map<string, Requested>;
	/** The session context for the turn scheduler; with none, no follow-up starts a turn. */
	ctx?: ExtensionContext;
	/** The extension API that the scheduler sends through. */
	pi: ExtensionAPI;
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
	/** Workstream replies already announced (`workstreamKey` → `replyMark`), as `revisedSeen`. */
	repliedSeen: Map<string, string>;
	/**
	 * Announced replies the user has not opened /desk for yet, kept in the footer:
	 * `workstreamKey` → name, oldest first. This process's only: a new session
	 * (`/new`, a reload) starts with none, and an older reply shows on its row.
	 */
	unreadReplies: Map<string, string>;
	/** The /desk board is open here: the footer's way in is moot. */
	boardOpen: boolean;
	/** Decisions seen snoozed; each is announced once when its snooze runs out. */
	snoozedSeen: Set<number>;
	/** The footer text set last; undefined when cleared. */
	footer?: string;
	/** This session's question dialogs and their desk copies. */
	dialog: DialogState;
	/** Removes the listeners on Pi's event bus. */
	unsubscribe: Array<() => void>;
}

/** The small lifecycle interface of the answer watcher. */
export interface Watcher {
	/** Watch the decisions `sessionId` raised. Replaces any earlier watcher. */
	start(
		pi: ExtensionAPI,
		sessionId: string,
		ui?: DeskUi,
		isIdle?: () => boolean,
		bell?: () => void,
		ctx?: ExtensionContext,
	): Promise<void>;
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
	/** The board opened or closed here: while open, the footer leaves out its way in. */
	setBoardOpen(desk: DeskStore, open: boolean): void;
	/** `/desk` opened: the replies kept in the footer are read now. Returns their workstreams. */
	takeUnreadReplies(desk: DeskStore): string[];
	/** `/desk` undo: open the decision again while the asking session was not told. */
	undoAsUser(desk: DeskStore, id: number): Decision;
	/** `message_end`: mark the decisions in a follow-up delivered when it enters the conversation. */
	onMessageEnd(message: unknown): Promise<void>;
	/** `agent_settled`: release sent follow-ups that did not arrive. */
	onSettled(): void;
	/** The dialog `call` closed (all of them when omitted): drop its copies the dialog did not take. */
	closeDialog(desk: DeskStore, call?: string): void;
	/**
	 * The desk could not be opened. When its schema is newer than this code, tell
	 * the user once per process, through `ui` or the watcher's UI. Other errors stay silent.
	 */
	noteOpenError(error: unknown, ui?: DeskUi): void;
}

let state: WatcherState | undefined;
/**
 * The too-new notice was shown in this process. Module state, not `WatcherState`:
 * each `session_start` makes a new watcher, and the notice must not repeat.
 */
let tooNewNoticed = false;
/** How long a user's answer is held before delivery; a test hook shortens it. */
let undoHoldMs = UNDO_MS;

function noteOpenError(error: unknown, ui: DeskUi | undefined = state?.ui): void {
	if (tooNewNoticed || !ui) return;
	const info = schemaTooNew(error);
	if (!info) return;
	try {
		ui.notify(formatSchemaTooNewNotice(deskFilePath(), info), "warning");
	} catch {
		return; // Not shown: the next failed open tries again.
	}
	tooNewNoticed = true;
}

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

function setBoardOpen(desk: DeskStore, open: boolean): void {
	if (!state) return;
	if (state.boardOpen === open) return;
	state.boardOpen = open;
	refresh(desk);
}

function takeUnreadReplies(desk: DeskStore): string[] {
	if (!state || state.unreadReplies.size === 0) return [];
	// Newest first: the board opens on the latest.
	const names = [...state.unreadReplies.values()].reverse();
	state.unreadReplies.clear();
	refresh(desk);
	return names;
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
 * conversation (`onMessageEnd`): while the agent runs, the request waits in the
 * turn scheduler, and after the send Esc can still drop the message.
 */
function checkAnswers(pi: ExtensionAPI, desk: DeskStore): void {
	const w = state;
	if (!w) return;
	if (w.toMark.size > 0) {
		desk.markDelivered([...w.toMark]);
		w.toMark.clear();
	}
	if (sentKeys(w).length > 0) {
		w.inFlightTicks++;
		if (w.inFlightTicks >= IN_FLIGHT_IDLE_TICKS && w.isIdle?.()) releaseInFlight(w);
	} else {
		w.inFlightTicks = 0;
	}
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
		if (current.dialog) continue;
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
	// One request for each decision: two answers in one tick go as two turns, one after each settled run.
	for (const d of resolved) {
		const id = d.id;
		requestFollowUp(
			pi,
			w,
			answerKey(id),
			// Only the id: the details are saved in the session file, and the
			// raw records hold other sessions' ids and uncleaned text.
			{
				customType: ANSWER_MESSAGE_TYPE,
				content: formatFollowUp([d]),
				details: { decisions: [{ id }] },
			},
			{
				track: () => w.inFlight.add(id),
				untrack: () => w.inFlight.delete(id),
			},
		);
	}
	for (const d of questions) {
		const at = d.askedBackAt ?? "";
		requestFollowUp(
			pi,
			w,
			questionKey(d.id),
			{
				customType: QUESTION_MESSAGE_TYPE,
				content: formatQuestionsBack([d]),
				details: { questions: [{ id: d.id, at: d.askedBackAt }] },
			},
			{
				track: () => w.questionsInFlight.set(d.id, at),
				// A newer question back on the same decision stays in flight.
				untrack: () => {
					if (w.questionsInFlight.get(d.id) === at) w.questionsInFlight.delete(d.id);
				},
			},
		);
	}
	sendWorkstreamNews(pi, desk, w);
	if (answerDialogs(pi, desk, w.dialog, now, undoHoldMs, dialogHost(w, desk))) held = true;
	for (const id of done) w.watched.delete(id);
	w.lastVersion = version;
	// Nothing in the file changes when a hold ends: look again on the next tick.
	w.dirty = held;
}

/**
 * Tell this session what the user did to the workstreams it tracks: their
 * edits on the board, and their questions. Marked when the follow-up enters the
 * conversation (`answerDelivered`), like an answer.
 */
function sendWorkstreamNews(pi: ExtensionAPI, desk: DeskStore, w: WatcherState): void {
	if (!w.sessionId) return;
	const news = desk
		.workstreamNews(w.source)
		.filter((n) => !w.workstreamsInFlight.has(workstreamKey(n.workstream.name)))
		.map((n) => ({ ...n, changes: n.edits.map(editText).filter((t) => t !== "") }))
		.filter((n) => {
			if (n.asked || n.changes.length > 0) return true;
			// Only edits with nothing to say (a workstream the user created empty): no turn for them.
			const last = n.edits.at(-1)?.id;
			try {
				if (last !== undefined) desk.markEditsDelivered(n.workstream.name, last);
			} catch {
				// Locked: the next tick tries again; the rest of this tick goes on.
			}
			return false;
		});
	for (const n of news) {
		const name = workstreamKey(n.workstream.name);
		requestFollowUp(
			pi,
			w,
			workstreamRequestKey(name),
			{
				customType: WORKSTREAM_MESSAGE_TYPE,
				content: formatWorkstreamNews([n]),
				details: {
					workstreams: [
						{
							name: n.workstream.name,
							...(n.asked ? { askedAt: n.workstream.askedAt } : {}),
							...(n.edits.length > 0 ? { upTo: n.edits.at(-1)?.id } : {}),
						},
					],
				},
			},
			{
				track: () => w.workstreamsInFlight.add(name),
				untrack: () => w.workstreamsInFlight.delete(name),
			},
		);
	}
}

/** One key per workstream for `workstreamsInFlight` and `repliedSeen`: names compare without case. */
function workstreamKey(name: string): string {
	return name.toLowerCase();
}

/** Which reply a workstream holds: two replies can share a millisecond, not their text too. */
function replyMark(ws: Workstream): string | undefined {
	return ws.repliedAt === undefined ? undefined : `${ws.repliedAt} ${ws.reply ?? ""}`;
}

/** The workstreams in a `mono-desk-workstream` message, or undefined for any other message. */
function workstreamNewsOf(message: unknown): Array<{ name: string; askedAt?: string; upTo?: number }> | undefined {
	const m = message as { role?: unknown; customType?: unknown; details?: { workstreams?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== WORKSTREAM_MESSAGE_TYPE) return undefined;
	const items = m.details?.workstreams;
	if (!Array.isArray(items)) return [];
	return items.flatMap((item) => {
		const { name, askedAt, upTo } = (item ?? {}) as { name?: unknown; askedAt?: unknown; upTo?: unknown };
		if (typeof name !== "string") return [];
		return [
			{
				name,
				...(typeof askedAt === "string" ? { askedAt } : {}),
				...(Number.isInteger(upTo) ? { upTo: upTo as number } : {}),
			},
		];
	});
}

/** The request keys: one for each decision or workstream, so two items never replace each other. */
function answerKey(id: number): string {
	return `answer:${id}`;
}
function questionKey(id: number): string {
	return `question:${id}`;
}
function workstreamRequestKey(name: string): string {
	return `workstream:${name}`;
}
/** One wrap-up prompt waits at a time: a newer `/desk wrap` replaces it. */
const WRAP_REQUEST_KEY = "wrap";

/** The turn scheduler of the watched session, or undefined with no session context. */
function schedulerOf(pi: ExtensionAPI, w: WatcherState): TurnScheduler | undefined {
	return w.ctx ? turnScheduler(pi, w.ctx) : undefined;
}

/** The keys of the desk requests that still wait in the scheduler: not sent yet. */
function waitingKeys(w: WatcherState): Set<string> {
	const scheduler = schedulerOf(w.pi, w);
	return new Set((scheduler?.pending() ?? []).filter((r) => r.source === "desk").map((r) => r.key));
}

/** The requests that left the scheduler queue (sent) and did not arrive yet. */
function sentKeys(w: WatcherState): string[] {
	if (w.requested.size === 0) return [];
	const waiting = waitingKeys(w);
	return [...w.requested.keys()].filter((key) => !waiting.has(key));
}

/**
 * Ask the turn scheduler for one follow-up that starts a turn. `track` marks what it
 * carries as in flight, so a tick does not ask again while the request waits or Pi
 * holds the message. The scheduler sends it when the session is idle.
 */
function requestFollowUp(
	pi: ExtensionAPI,
	w: WatcherState,
	key: string,
	message: { customType: string; content: string; details: Record<string, unknown> },
	items: Requested,
): void {
	const scheduler = schedulerOf(pi, w);
	if (!scheduler) return;
	items.track();
	w.requested.set(key, items);
	scheduler.request({ source: "desk", key, message: { ...message, display: true }, deliverAs: "followUp" });
}

/** The message with this key entered the conversation: drop a copy that waits to go again. */
function arrived(w: WatcherState, key: string): void {
	w.requested.delete(key);
	schedulerOf(w.pi, w)?.cancel("desk", key);
}

/** `rpiv:ask-user:prompt`: copy the questions of a dialog that listens for an answer. */
async function dialogOpened(w: WatcherState, data: unknown): Promise<void> {
	const p = data as { toolCallId?: unknown; answerable?: unknown } | undefined;
	if (p?.answerable !== true || typeof p.toolCallId !== "string") return;
	const call = p.toolCallId;
	let desk: DeskStore;
	try {
		desk = await getDesk();
	} catch (error) {
		if (state === w) noteOpenError(error);
		return; // Not openable now: the dialog still works in this session.
	}
	if (state !== w) return;
	try {
		copyDialog(desk, w.dialog, call, data, dialogHost(w, desk));
	} catch {
		// Locked past the busy timeout: the dialog still works in this session.
	}
}

function dialogHost(w: WatcherState, desk: DeskStore): DialogHost {
	return { warn: (text) => w.ui?.notify(text, "warning"), changed: () => refresh(desk) };
}

function closeDialog(desk: DeskStore, call?: string): void {
	const w = state;
	if (w) closeDialogs(desk, w.dialog, call, dialogHost(w, desk));
}

/** The decision ids in a `mono-desk-answer` message, or undefined for any other message. */
function answerIds(message: unknown): number[] | undefined {
	const m = message as { role?: unknown; customType?: unknown; details?: { decisions?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== ANSWER_MESSAGE_TYPE) return undefined;
	const decisions = m.details?.decisions;
	if (!Array.isArray(decisions)) return [];
	return decisions.map((d) => (d as { id?: unknown })?.id).filter((id): id is number => Number.isInteger(id));
}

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

/**
 * `message_end`: a follow-up with answers or questions back entered the
 * conversation. Mark them delivered and stop watching the answered ones. When
 * an answer's mark fails (a locked file), the next tick tries again and the
 * follow-up is not sent again; a question back's failed mark sends it again.
 * The user's workstream edits and questions are marked as told
 * (`markWorkstreamAskDelivered`, `markEditsDelivered`); a failed mark sends
 * them again.
 */
async function answerDelivered(message: unknown): Promise<void> {
	const workstreams = workstreamNewsOf(message);
	if (workstreams) {
		const w = state;
		if (w) {
			for (const n of workstreams) {
				const name = workstreamKey(n.name);
				w.workstreamsInFlight.delete(name);
				arrived(w, workstreamRequestKey(name));
			}
		}
		try {
			const desk = await getDesk();
			for (const n of workstreams) {
				if (n.askedAt !== undefined) desk.markWorkstreamAskDelivered(n.name, n.askedAt);
				if (n.upTo !== undefined) desk.markEditsDelivered(n.name, n.upTo);
			}
			// A newer question or edit skipped while this was in flight goes on the next tick:
			// this write does not move data_version here.
			markDirty();
		} catch {
			// Not marked: the next tick sends it again.
			markDirty();
		}
		return;
	}
	const questions = questionsBack(message);
	if (questions) {
		const w = state;
		if (w) {
			for (const q of questions) {
				// Only the question that arrived: a newer one on the same decision stays in flight.
				if (w.questionsInFlight.get(q.id) !== q.at) continue;
				w.questionsInFlight.delete(q.id);
				arrived(w, questionKey(q.id));
			}
		}
		try {
			const desk = await getDesk();
			for (const q of questions) desk.markAskedBackDelivered(q.id, q.at);
		} catch {
			// Not marked: the next tick sends the question again.
			markDirty();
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
			arrived(w, answerKey(id));
		}
	}
	try {
		(await getDesk()).markDelivered(ids);
	} catch {
		if (w && state === w) for (const id of ids) w.toMark.add(id);
	}
}

/**
 * Release the follow-ups that the scheduler sent and that did not arrive, so the
 * next tick asks for them again. A request that still waits in the scheduler is
 * not lost: it stays in flight.
 */
function releaseInFlight(w: WatcherState): void {
	for (const key of sentKeys(w)) {
		w.requested.get(key)?.untrack();
		w.requested.delete(key);
	}
	w.inFlightTicks = 0;
	w.dirty = true;
}

/**
 * `agent_settled`: the run is over, so each sent follow-up entered the
 * conversation or was dropped (Esc clears the queue). Release the ones that did
 * not arrive, so the next tick asks for them again. Not on `agent_end`: a retry, a
 * compaction or a queued message can start another run after it. This stays with
 * the scheduler: it takes a request out of its queue when it sends, and it does
 * not send a message again that Pi dropped.
 */
function answersSettled(): void {
	if (state && state.requested.size > 0) releaseInFlight(state);
}

/** Set the footer from the desk as it is now; a no-op when it did not change. */
function refreshFooter(
	desk: DeskStore,
	w: WatcherState,
	open: readonly Decision[],
	workstreams: readonly Workstream[] = desk.listWorkstreams(),
): void {
	if (!w.ui) return;
	const footer = formatFooter({
		open,
		live: desk.listSessions(),
		workstreams,
		replied: [...w.unreadReplies.values()],
		boardOpen: w.boardOpen,
		sessionId: w.sessionId,
		now: desk.now().toISOString(),
		paint: w.ui.theme ? (color, text) => w.ui?.theme?.fg(color, text) ?? text : undefined,
	});
	if (footer !== w.footer) {
		w.ui.setStatus(FOOTER_KEY, footer);
		w.footer = footer;
	}
}

/**
 * Keep the footer current, and announce, once per process, each decision that
 * another session raised after this one started, each that turns overdue, each
 * revision and workstream reply from another session, and each snooze that ran out.
 */
function checkFooter(desk: DeskStore, w: WatcherState, open: readonly Decision[]): void {
	if (!w.ui) return;
	const now = desk.now().toISOString();
	// Done ones too, for their replies; the footer counts the others.
	const workstreams = desk.listWorkstreams({ includeDone: true });
	refreshFooter(
		desk,
		w,
		open,
		workstreams.filter((ws) => ws.status !== "done"),
	);
	const source = w.source;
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
	// The board open here: a notice's closing "Answer it with /desk" points at what is on screen.
	const ui = w.ui;
	const say = (text: string, level: "info" | "warning"): void =>
		ui.notify(w.boardOpen ? withoutWayIn(text) : text, level);
	if (fresh.length > NOTICE_BURST) say(formatNewDecisionsNotice(fresh.length), "info");
	else for (const d of fresh) say(formatNewDecisionNotice(desk, d, w.sessionId), "info");
	if (overdue.length > NOTICE_BURST) say(formatOverdueDecisionsNotice(overdue.length), "warning");
	else for (const d of overdue) say(formatOverdueNotice(d), "warning");
	// A revision from the asker, usually its reply to the user's question back.
	for (const d of open) {
		if (d.revisedAt === undefined || w.revisedSeen.get(d.id) === d.revisedAt) continue;
		w.revisedSeen.set(d.id, d.revisedAt);
		if (d.source !== source) say(formatRevisedNotice(desk, d, w.sessionId), "info");
	}
	// A session's reply to the user's question about its workstream, read where they asked.
	let replied = false;
	for (const ws of workstreams) {
		const key = workstreamKey(ws.name);
		const mark = replyMark(ws);
		if (mark === undefined || w.repliedSeen.get(key) === mark) continue;
		w.repliedSeen.set(key, mark);
		if (ws.source !== source) {
			// Always told, the board open or not: the notice carries the reply, so none goes unseen.
			say(formatWorkstreamReplyNotice(desk, ws), "info");
			// Moved to the end: the latest reply is last.
			w.unreadReplies.delete(key);
			w.unreadReplies.set(key, ws.name);
			replied = true;
		}
	}
	if (replied)
		refreshFooter(
			desk,
			w,
			open,
			workstreams.filter((ws) => ws.status !== "done"),
		);
	// Back from a snooze that ran out (one woken with `s` has no snooze time left to run out).
	for (const d of open) {
		if (isSnoozed(d, now)) w.snoozedSeen.add(d.id);
		else if (w.snoozedSeen.delete(d.id) && d.snoozedUntil !== undefined) say(formatUnsnoozedNotice(d), "info");
	}
}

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
	const mine = open.filter((d) => d.source === w.source).length;
	const tracked = desk
		.listWorkstreams()
		.filter((ws) => ws.source === w.source)
		.map((ws) => ws.name);
	// No session context: no turn to ask for.
	const scheduler = schedulerOf(pi, w);
	if (!scheduler) return;
	scheduler.request({
		source: "desk",
		key: WRAP_REQUEST_KEY,
		message: {
			customType: WRAP_MESSAGE_TYPE,
			content: formatWrapPrompt(role, mine, tracked),
			display: true,
			details: { at },
		},
		deliverAs: "followUp",
	});
	w.wrapSeen = at;
}

/**
 * Load what this session raised before this process started: its open
 * decisions, and the resolved ones it never got news on (answered while it was
 * not running). Match on the session id only. A decision that a goal holds is
 * left out: mono-goal acts on its answer. Decisions open now count as seen,
 * so only new ones are announced, and overdue ones now count as announced.
 */
function loadWatched(w: WatcherState, desk: DeskStore, open: readonly Decision[]): void {
	const source = w.source;
	// A goal's decision is the goal's: mono-goal polls it and acts on the answer.
	const goals = new Set(desk.listGoalDecisionIds());
	for (const d of dropOrphanCopies(desk, w.dialog, [...open, ...desk.listUndelivered(source)])) {
		if (d.source === source && !goals.has(d.id) && !w.watched.has(d.id)) w.watched.set(d.id, d);
	}
	const now = desk.now().toISOString();
	for (const d of open) {
		w.seen.add(d.id);
		if (d.dueAt !== undefined && d.dueAt < now) w.overdueSeen.add(d.id);
		if (d.revisedAt) w.revisedSeen.set(d.id, d.revisedAt);
	}
	// Done ones too: a reply can come with the last track, or before a reopen.
	for (const ws of desk.listWorkstreams({ includeDone: true })) {
		const mark = replyMark(ws);
		if (mark !== undefined) w.repliedSeen.set(workstreamKey(ws.name), mark);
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
	} catch (error) {
		// Not openable now (locked, old Node); the next tick tries again. A newer
		// schema does not go away by itself: the user is told once.
		if (state === w) noteOpenError(error);
		return;
	}
	if (state !== w) return;
	try {
		const open = desk.listDecisions();
		if (!w.loaded) loadWatched(w, desk, open);
		const source = w.source;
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
 * see a follow-up that an idle session did not take. `ctx` gives the turn
 * scheduler that sends each follow-up.
 */
async function start(
	pi: ExtensionAPI,
	sessionId: string,
	ui?: DeskUi,
	isIdle?: () => boolean,
	bell?: () => void,
	ctx?: ExtensionContext,
): Promise<void> {
	stop();
	if (!sessionId) return;
	const w: WatcherState = {
		sessionId,
		source: sourceFor(sessionId),
		ui,
		bell,
		loaded: false,
		watched: new Map(),
		inFlight: new Set(),
		questionsInFlight: new Map(),
		workstreamsInFlight: new Set(),
		inFlightTicks: 0,
		requested: new Map(),
		ctx,
		pi,
		toMark: new Set(),
		isIdle,
		timer: setInterval(() => void tick(pi, w), WATCH_INTERVAL_MS),
		dirty: false,
		wrapSeen: new Date().toISOString(),
		seen: new Set(),
		overdueSeen: new Set(),
		snoozedSeen: new Set(),
		revisedSeen: new Map(),
		repliedSeen: new Map(),
		unreadReplies: new Map(),
		boardOpen: false,
		dialog: newDialogState(sourceFor(sessionId)),
		unsubscribe: [],
	};
	w.timer.unref?.();
	state = w;
	w.unsubscribe.push(
		pi.events.on(ASK_USER_PROMPT_CHANNEL, (data) => void dialogOpened(w, data)),
		pi.events.on(ASK_USER_ANSWERED_CHANNEL, (data) => {
			noteTaken(w.dialog, data);
			w.dirty = true;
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
	setBoardOpen,
	takeUnreadReplies,
	onMessageEnd: answerDelivered,
	onSettled: answersSettled,
	closeDialog,
	noteOpenError,
};

/** Test hook: reset the shared desk connection, the watcher and presence. */
export async function __resetDesk(path?: string): Promise<void> {
	await closeDesk();
	__setDeskPath(path);
	stop();
	__resetPresence();
	undoHoldMs = UNDO_MS;
	tooNewNoticed = false;
}

/** Test hook: deliver a user's answer after `ms` instead of the undo window. */
export function __setUndoHold(ms: number): void {
	undoHoldMs = ms;
}
