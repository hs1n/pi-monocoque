/**
 * `/desk` — the desk from inside Pi.
 *
 * - `/desk` lists the open decisions. Choose one to see it in full, then pick
 *   an option, type an answer, or withdraw it. The last entry shows the
 *   workstreams and the sessions.
 * - `/desk role <name>` names this session's role, shown in its title and in
 *   other sessions' footers.
 * - `/desk wrap` asks every running session, after confirming, to record where
 *   its work stands for tomorrow; `/desk` shows it in the morning.
 * - `/desk doctor` reports the desk file's health, read-only; `/desk export
 *   [<workstream>]` writes one workstream, or all open ones, to a Markdown file.
 *   Both are for the user only: no turn starts and nothing enters the context.
 *
 * The user writes here as the user (`answeredBy: "user"`), also for decisions
 * other sessions raised: that is what the desk is for. The tool's rule that an
 * agent cannot settle another session's decision is not changed by this.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Decision, DeskError, type DeskStore, type Workstream, type WorkstreamPatch } from "@hs1n/mono-desk-store";
import { type BoardAction, type BoardView, DeskBoard, type WorkstreamEdit } from "./board.js";
import { getDesk } from "./desk.js";
import { deskDoctor } from "./doctor.js";
import { exportDesk } from "./export.js";
import { currentPresence, normalizeRole, setPresenceRole } from "./presence.js";
import {
	type BoardSnapshot,
	boardDecision,
	boardResolved,
	boardUndo,
	boardWorkstreams,
	CHANGES_SHOWN,
	canAskBack,
	contextIsLong,
	describeAsker,
	deskOrder,
	displayAsker,
	formatAnswerPrompt,
	formatAskBackPrompt,
	formatAskedBackNotice,
	formatBellNotice,
	formatContextNotice,
	formatDecisionDetail,
	formatDecisionLabel,
	formatDeskTitle,
	formatDraftNote,
	formatOptions,
	formatOverview,
	formatOverviewLabel,
	formatRefusedNotice,
	formatResolutionNotice,
	formatRevisedMeanwhileNotice,
	formatSnoozeNotice,
	formatUndoNotice,
	formatUndoRefusedNotice,
	formatWorkstreamAskedNotice,
	formatWorkstreamAskPrompt,
	formatWorkstreamAskWithdrawnNotice,
	formatWorkstreamChoice,
	formatWorkstreamEditedNotice,
	formatWorkstreamGoneNotice,
	isBlocking,
	isSnoozed,
	localDayStart,
	quote,
	safeText,
	tomorrowMorning,
	trackerRole,
	workstreamSince,
} from "./render.js";
import { watcher } from "./watcher.js";

export const COMMAND_NAME = "desk";
const ROLE_ARG = "role";
const WRAP_ARG = "wrap";
const HELP_ARG = "help";
const BELL_ARG = "bell";
const DOCTOR_ARG = "doctor";
const EXPORT_ARG = "export";
const USAGE =
	"usage: /desk, /desk role <name>, /desk bell [on|off], /desk wrap, /desk doctor, /desk export [<workstream>], /desk help";

/** `/desk help`: what each form does, and the board's keys. */
export const HELP_TEXT = [
	"/desk (or alt+k): answer the decisions that wait for you; Tab: Today (what you decided), then Workstreams (with the live sessions).",
	"/desk role <name>: set this session's role; it shows in every footer and on the desk (/desk role alone shows it).",
	"/desk bell on|off: ring the terminal bell for a new decision (on at first; one setting for every session).",
	"/desk wrap: before you stop for the day, ask every session to record where its work stands.",
	"/desk doctor: the desk file's health (path, size, schema, backups, sessions), read-only.",
	"/desk export [<workstream>]: write one workstream, or all open ones, with its log and decisions to a Markdown file (in .artifacts/ when it exists).",
	"Footer: ! N to decide · your turn: the sessions that stopped and wait for your next message · replied: a workstream answered your question.",
	"Decisions: 1-9 answer · enter choices · t type · e more context · c ask back · s/S snooze 1h/tomorrow (again: wake) · u undo · w withdraw.",
	"Workstreams: n next step · b blocked on · d done (on one done today: reopen) · c ask its session (with no session left: take back an unanswered question) · enter its decisions.",
	"Today: u undo an answer. Everywhere: tab/shift+tab switch tabs · ? show every hint (again: fewer) · esc back (from a workstream's decisions: to its row) or close · q close.",
].join("\n");

/** The last entry of the decision list starts with this; counts follow. */
export const OVERVIEW_LABEL = "Workstreams and sessions";
/** The shortcut that opens the desk, like `/desk`. */
export const DESK_SHORTCUT = "alt+k";
/** What an empty desk says, so a first look explains what the desk is for. */
export const EMPTY_DESK_TEXT =
	"Nothing to decide. When an agent needs a choice only you can make, it lands here and in the footer of every Pi session; answer it with /desk or alt+k, and the session that asked carries on. /desk help lists the commands and keys.";
export const TYPE_LABEL = "Type an answer";
export const WITHDRAW_LABEL = "Withdraw";
export const CONTEXT_LABEL = "Show the full context";
export const BACK_LABEL = "Back";
export const ASK_BACK_LABEL = "Ask the asker a question";
export const SNOOZE_LABEL = "Snooze for an hour";
export const WAKE_LABEL = "Wake it from snooze";
/** A dialog host's changes to a workstream, as the board's `n`, `b`, `d` and `c`. */
export const NEXT_LABEL = "Set the next step";
export const BLOCKED_LABEL = "Set what it is blocked on";
export const DONE_LABEL = "Mark it done";
/** On a workstream done today: done again asks to reopen it, as `d` does on the board. */
export const REOPEN_LABEL = "Reopen it";
export const TAKE_BACK_LABEL = "Take back your question";

/** `s` on the board puts a decision off for this long. */
const SNOOZE_MS = 60 * 60 * 1000;

/** The open board reads the desk this often: the undo countdown counts seconds. */
const BOARD_REFRESH_MS = 1000;

function isTui(ctx: ExtensionContext): boolean {
	return (ctx as { mode?: string }).mode === "tui";
}

/** A decision's revision as the user saw it: a change since means they decide on old text. */
function revisionOf(d: Decision): string {
	return d.revisedAt ?? "";
}

/**
 * The decision again, as the user saw it: undefined, after a notice, when it
 * closed or the asker revised it since (the options may differ now).
 */
function stillAsShown(
	ctx: ExtensionContext,
	desk: DeskStore,
	id: number,
	revision: string,
	draft?: string,
): Decision | undefined {
	const d = desk.getDecision(id);
	// A typed answer that cannot be recorded is quoted back, so the user can copy it.
	const kept = draft ? ` ${formatDraftNote(draft)}` : "";
	if (d.status !== "open") {
		ctx.ui.notify(`${formatRefusedNotice(id, `it is ${d.status}`, true)}${kept}`, "warning");
		return undefined;
	}
	if (revisionOf(d) !== revision) {
		ctx.ui.notify(`${formatRevisedMeanwhileNotice(d)}${kept}`, "warning");
		return undefined;
	}
	return d;
}

/** Run a desk write; a refusal from the store becomes one warning. */
function warnRefused(ctx: ExtensionContext, write: () => void, refused?: (message: string) => string): void {
	try {
		write();
	} catch (e) {
		if (!(e instanceof DeskError)) throw e;
		ctx.ui.notify(refused ? refused(e.message) : `desk: ${safeText(e.message)}`, "warning");
	}
}

/** `c`: ask the asking session a question; the decision stays open. */
async function askBack(ctx: ExtensionContext, desk: DeskStore, id: number, sessionId: string): Promise<void> {
	const d = desk.getDecision(id);
	const asker = displayAsker(describeAsker(desk, d.source, sessionId), d);
	const question = (await ctx.ui.input(formatAskBackPrompt(d, asker), "question"))?.trim();
	if (!question) return;
	warnRefused(ctx, () => {
		desk.askBack(d.id, question);
		watcher.refresh(desk);
		ctx.ui.notify(formatAskedBackNotice(d, asker), "info");
	});
}

/** `s` / `S`: put off for an hour or until tomorrow morning, or bring a snoozed one back. */
function snooze(ctx: ExtensionContext, desk: DeskStore, id: number, tomorrow: boolean): void {
	warnRefused(ctx, () => {
		const now = desk.now();
		const until = isSnoozed(desk.getDecision(id), now)
			? undefined
			: (tomorrow ? tomorrowMorning(now) : new Date(now.getTime() + SNOOZE_MS)).toISOString();
		const after = desk.snoozeDecision(id, until);
		watcher.refresh(desk);
		ctx.ui.notify(formatSnoozeNotice(after), "info");
	});
}

/** `/desk wrap`: one mark on the desk, which every session's watcher answers. */
async function wrap(ctx: ExtensionContext): Promise<void> {
	const desk = await getDesk();
	// This session wraps up too: say which one it is, so the list does not read as others only.
	const me = ctx.sessionManager.getSessionId() ?? "";
	const sessions = desk.listSessions();
	const mine = sessions.find((s) => s.id === me)?.role;
	const others = sessions.filter((s) => s.id !== me).map((s) => s.role);
	const othersText = `${others.length} other${others.length === 1 ? "" : "s"} (${others.join(", ")})`;
	const who =
		mine !== undefined
			? `this session (${mine})${others.length > 0 ? ` and ${othersText}` : ""}`
			: others.length === 1
				? `the running session (${others[0]})`
				: others.length > 1
					? `the ${others.length} running sessions (${others.join(", ")})`
					: "this session";
	const ok = await ctx.ui.confirm(
		"Wrap up for the day?",
		`Ask ${who} to record where their work stands (status, next step, blocker) and list what still waits for you. They start no new work.`,
	);
	if (!ok) return;
	desk.setMark("wrap");
	ctx.ui.notify(`Asked ${who} to wrap up. Tomorrow, /desk shows where you left off.`, "info");
}

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

function overviewText(desk: DeskStore): string {
	const now = desk.now();
	const since = workstreamSince(desk.getMark("wrap"), now);
	return formatOverview({
		decisions: desk.listDecisions(),
		workstreams: desk.listWorkstreams(),
		sessions: desk.listSessions(),
		meSessionId: currentPresence()?.sessionId,
		now,
		changes: {
			since,
			events: desk.listWorkstreamEvents(since.at, CHANGES_SHOWN),
			total: desk.countWorkstreamEvents(since.at),
		},
	});
}

/** Write the user's answer or withdrawal; false when the store refused it. */
function record(
	ctx: ExtensionContext,
	desk: DeskStore,
	d: Decision,
	resolution: { answer: string } | { withdraw: true },
	gone: boolean,
): boolean {
	try {
		watcher.resolveAsUser(desk, d.id, resolution);
	} catch (e) {
		if (!(e instanceof DeskError)) throw e;
		const elsewhere = desk.getDecision(d.id).status !== "open";
		ctx.ui.notify(formatRefusedNotice(d.id, e.message, elsewhere), "warning");
		return false;
	}
	ctx.ui.notify(formatResolutionNotice(d, resolution, gone, isTui(ctx)), "info");
	return true;
}

/**
 * One decision, in an RPC host: pick an option, type an answer, withdraw, ask
 * the asker, or snooze. Returns when done or on Back. A refused write (too
 * long, or resolved elsewhere) or a revision while the user chose shows the
 * decision again; one resolved elsewhere then returns.
 */
async function decide(ctx: ExtensionContext, desk: DeskStore, id: number, sessionId: string): Promise<void> {
	for (;;) {
		const d = desk.getDecision(id);
		if (d.status !== "open") {
			ctx.ui.notify(`#${id} is already ${d.status}.`, "info");
			return;
		}
		const revision = revisionOf(d);
		const asker = describeAsker(desk, d.source, sessionId);
		const labels = formatOptions(d);
		const fixed = [TYPE_LABEL, WITHDRAW_LABEL];
		if (canAskBack(d, asker)) fixed.push(ASK_BACK_LABEL);
		fixed.push(isSnoozed(d, desk.now()) ? WAKE_LABEL : SNOOZE_LABEL);
		if (d.context && contextIsLong(d)) fixed.push(CONTEXT_LABEL);
		fixed.push(BACK_LABEL);
		const choice = await ctx.ui.select(formatDecisionDetail(desk, d, sessionId), [...labels, ...fixed]);
		if (choice === undefined || choice === BACK_LABEL) return;
		if (choice === CONTEXT_LABEL) {
			ctx.ui.notify(formatContextNotice(d), "info");
			continue;
		}
		if (choice === ASK_BACK_LABEL) {
			await askBack(ctx, desk, id, sessionId);
			return;
		}
		if (choice === SNOOZE_LABEL || choice === WAKE_LABEL) {
			snooze(ctx, desk, id, false);
			return;
		}
		let resolution: { answer: string } | { withdraw: true };
		if (choice === WITHDRAW_LABEL) resolution = { withdraw: true };
		else if (choice === TYPE_LABEL) {
			const typed = (await ctx.ui.input(formatAnswerPrompt(d), "answer"))?.trim();
			if (!typed) continue;
			resolution = { answer: typed };
		} else {
			const index = labels.indexOf(choice);
			if (index < 0) return;
			// The stored option, not the cleaned label.
			resolution = { answer: d.options[index] };
		}
		// The dialogs can stay open for minutes: decide only on what the user saw.
		const draft = choice === TYPE_LABEL && "answer" in resolution ? resolution.answer : undefined;
		const current = stillAsShown(ctx, desk, id, revision, draft);
		if (!current) {
			if (desk.getDecision(id).status === "open") continue;
			return;
		}
		if (record(ctx, desk, current, resolution, asker.gone)) return;
	}
}

/** Whether a decision's asking agent is stopped and waits, for `deskOrder`. */
function blockingFor(desk: DeskStore, sessionId: string): (d: Decision) => boolean {
	const cache = new Map<string, boolean>();
	return (d) => {
		let blocking = cache.get(d.source);
		if (blocking === undefined) {
			blocking = isBlocking(describeAsker(desk, d.source, sessionId));
			cache.set(d.source, blocking);
		}
		return blocking;
	};
}

/**
 * The workstreams the board lists: the open ones, then today's done ones, so a done by
 * mistake can be reopened with d. Two reads: a name is kept once, should one move between.
 */
function boardWorkstreamList(desk: DeskStore): Workstream[] {
	const seen = new Set<string>();
	return [...desk.listWorkstreams(), ...desk.listDoneSince(localDayStart(desk.now()))].filter((w) => {
		if (seen.has(w.name)) return false;
		seen.add(w.name);
		return true;
	});
}

/** The board's data: the open decisions in desk order, and the overview. */
export function boardSnapshot(desk: DeskStore, sessionId: string): BoardSnapshot {
	const now = desk.now();
	const decisions = deskOrder(desk.listDecisions(), now, blockingFor(desk, sessionId));
	const resolved = desk.listResolvedSince(localDayStart(now));
	const snapshot: BoardSnapshot = {
		title: formatDeskTitle(decisions, now),
		decisions: decisions.map((d) => boardDecision(desk, d, sessionId)),
		today: resolved.map((d) => boardResolved(desk, d, sessionId)),
		overview: overviewText(desk),
		workstreams: boardWorkstreams(boardWorkstreamList(desk), decisions, desk.listSessions(), now),
	};
	const undo = boardUndo(resolved, now);
	if (undo) snapshot.undo = undo;

	if (decisions.length === 0 && desk.listWorkstreams().length === 0 && desk.listSessions().length <= 1) {
		snapshot.empty = EMPTY_DESK_TEXT;
	}
	return snapshot;
}

/**
 * Record what the board chose. `revision` is the chosen decision's as the
 * board showed it: an answer to a decision revised since is not recorded.
 * Typing and withdrawing ask first, outside the board, and check again after.
 */
async function act(
	ctx: ExtensionContext,
	desk: DeskStore,
	action: Exclude<BoardAction, { kind: "close" } | { kind: "workstream" }>,
	sessionId: string,
	revision: string,
): Promise<void> {
	switch (action.kind) {
		case "askBack":
			return askBack(ctx, desk, action.id, sessionId);
		case "snooze":
			return snooze(ctx, desk, action.id, action.tomorrow === true);
		case "undo":
			warnRefused(
				ctx,
				() => {
					watcher.undoAsUser(desk, action.id);
					ctx.ui.notify(formatUndoNotice(action.id), "info");
				},
				() => formatUndoRefusedNotice(action.id),
			);
			return;
	}
	const shown = stillAsShown(ctx, desk, action.id, revision);
	if (!shown) return;
	const gone = describeAsker(desk, shown.source, sessionId).gone;
	let resolution: { answer: string } | { withdraw: true };
	let draft: string | undefined;
	if (action.kind === "answer") {
		const answer = shown.options[action.option];
		if (answer === undefined) return;
		resolution = { answer };
	} else if (action.kind === "type") {
		const typed = (await ctx.ui.input(formatAnswerPrompt(shown), "answer"))?.trim();
		if (!typed) return;
		resolution = { answer: typed };
		draft = typed;
	} else {
		// The question too: w is one key away from the others, so say what goes.
		const title = `Withdraw #${shown.id}? ${quote(cutText(shown.question))}`;
		if (!(await ctx.ui.confirm(title, "The asking session is told it was withdrawn."))) return;
		resolution = { withdraw: true };
	}
	// The input and the confirm wait for the user: the asker may have revised it meanwhile.
	const d = action.kind === "answer" ? shown : stillAsShown(ctx, desk, action.id, revision, draft);
	if (d) record(ctx, desk, d, resolution, gone);
}

/**
 * The board's Workstreams tab: the user marks a workstream done, or sets its
 * next step or what it waits on, or asks the session that tracks it a question
 * (with no live session, `c` takes a waiting question back). Written as the
 * user's, so the workstream keeps the session that tracks it, and the change log
 * says the user made it.
 */
async function editWorkstream(
	ctx: ExtensionContext,
	desk: DeskStore,
	action: Extract<BoardAction, { kind: "workstream" }>,
): Promise<void> {
	const current = findWorkstream(desk, action.name);
	if (!current) {
		ctx.ui.notify(formatWorkstreamGoneNotice(action.name), "warning");
		return;
	}
	const label = quote(current.name);
	if (action.edit === "ask") {
		const role = trackerRole(desk, current);
		if (role === undefined) {
			// No session left to answer: `c` takes the question back.
			if (current.asked === undefined) return;
			if (!(await ctx.ui.confirm(`Take back your question about ${label}?`, quote(current.asked)))) return;
			warnRefused(ctx, () => {
				const after = desk.withdrawWorkstreamAsk(current.name);
				watcher.refresh(desk);
				ctx.ui.notify(formatWorkstreamAskWithdrawnNotice(after), "info");
			});
			return;
		}
		const prompt = formatWorkstreamAskPrompt(current, role, desk.now());
		const question = (await ctx.ui.input(prompt, "question"))?.trim();
		if (!question) return;
		warnRefused(ctx, () => {
			const asked = desk.askWorkstream(current.name, question);
			watcher.refresh(desk);
			ctx.ui.notify(formatWorkstreamAskedNotice(asked, role), "info");
		});
		return;
	}
	let patch: WorkstreamPatch;
	// Pi's input has a placeholder, not a prefilled value: the current text goes in the
	// title, cleaned, and Enter on an empty field cancels, so it never clears by accident.
	if (action.edit === "done" && current.status === "done") {
		if (!(await ctx.ui.confirm(`Reopen ${label}?`, "It goes back to active, on the list again."))) return;
		patch = { status: "active" };
	} else if (action.edit === "done") {
		// Done while decisions on it wait: say so, they stay open and are not answered by this.
		// Snoozed ones too: they stay open as well.
		const name = current.name.toLowerCase();
		const waiting = desk.listDecisions().filter((d) => d.workstream?.toLowerCase() === name).length;
		const open =
			waiting > 0 ? ` ${waiting === 1 ? "1 decision on it stays" : `${waiting} decisions on it stay`} open.` : "";
		const note = `It leaves the list after today, until a session tracks it as active again; d reopens it today.${open}`;
		if (!(await ctx.ui.confirm(`Mark ${label} done?`, note))) return;
		// Done work waits on nothing: a blocker left on it would read as a contradiction.
		patch = { status: "done", ...(current.blockedOn ? { blockedOn: null } : {}) };
	} else if (action.edit === "next") {
		const now = current.next ? `now: ${quote(cutText(current.next))}; ` : "";
		const next = (await ctx.ui.input(`Next step for ${label} (${now}type - to clear it)`, "next step"))?.trim();
		if (!next) return;
		patch = { next: next === "-" ? null : next };
	} else {
		const now = current.blockedOn ? `now: ${quote(cutText(current.blockedOn))}; ` : "";
		const on = (
			await ctx.ui.input(`What ${label} is blocked on (${now}type - to unblock it)`, "who or what")
		)?.trim();
		if (!on) return;
		patch =
			on === "-"
				? { blockedOn: null, ...(current.status === "blocked" ? { status: "active" } : {}) }
				: { blockedOn: on, status: "blocked" };
	}
	// The dialog waited for the user: the workstream may be gone (pruned) since.
	if (!findWorkstream(desk, current.name)) {
		ctx.ui.notify(formatWorkstreamGoneNotice(current.name), "warning");
		return;
	}
	warnRefused(ctx, () => {
		const after = desk.upsertWorkstream(current.name, patch, { by: "user" });
		// Its session is told on the next tick; this write does not change data_version here.
		watcher.refresh(desk);
		// Compared on what the user sees, so an agent's write meanwhile is not taken for this one.
		const changed =
			after.status !== current.status || after.next !== current.next || after.blockedOn !== current.blockedOn;
		ctx.ui.notify(formatWorkstreamEditedNotice(after, changed), "info");
	});
}

/** The workstream `name`, or undefined when it is not on the desk. */
function findWorkstream(desk: DeskStore, name: string): Workstream | undefined {
	try {
		return desk.getWorkstream(name);
	} catch (e) {
		if (e instanceof DeskError) return undefined;
		throw e;
	}
}

/** At most 60 characters of a stored field, for a dialog title. */
function cutText(text: string): string {
	const chars = Array.from(text);
	return chars.length > 60 ? `${chars.slice(0, 59).join("")}…` : text;
}

/** Said when the board closes because nothing is left to decide. */
export const DESK_CLEAR_TEXT = "The desk is clear: nothing left to decide.";

/**
 * The TUI board: mounted, acted on, mounted again until closed. While open it
 * reads the desk every `BOARD_REFRESH_MS`, so an answer from another process
 * or a new decision shows without reopening it.
 */
async function showBoard(ctx: ExtensionContext, desk: DeskStore, sessionId: string): Promise<void> {
	// Its dialogs (input, confirm) count as open too: the board comes back after them.
	watcher.setBoardOpen(desk, true);
	try {
		await boardLoop(ctx, desk, sessionId);
	} finally {
		watcher.setBoardOpen(desk, false);
	}
}

async function boardLoop(ctx: ExtensionContext, desk: DeskStore, sessionId: string): Promise<void> {
	let selectedId: number | undefined;
	// A reply the user was told of in the footer: open where it shows, unless something waits to be decided.
	// Only one the board lists: a done workstream has a row only on the day it was done.
	const listed = new Set(boardWorkstreamList(desk).map((w) => w.name));
	const replied = watcher.takeUnreadReplies(desk).filter((name) => listed.has(name));
	const toDecide = desk.listDecisions().some((d) => !isSnoozed(d, desk.now()));
	let selectedWorkstream: string | undefined = replied.length > 0 && !toDecide ? replied[0] : undefined;
	let view: BoardView = selectedWorkstream !== undefined ? "overview" : "decisions";
	let closeWhenClear = false;
	/** The snapshot the board shows now, for the revision the user decided on. */
	let shown: BoardSnapshot | undefined;
	for (;;) {
		const action = await ctx.ui.custom<BoardAction>((tui, theme, _keys, done) => {
			let timer: ReturnType<typeof setInterval> | undefined;
			const finish = (a: BoardAction) => {
				if (timer) clearInterval(timer);
				done(a);
			};
			shown = boardSnapshot(desk, sessionId);
			const board = new DeskBoard(shown, theme, finish, {
				selectedId,
				selectedWorkstream,
				view,
				closeWhenClear,
			});
			timer = setInterval(() => {
				try {
					shown = boardSnapshot(desk, sessionId);
					board.update(shown);
					tui.requestRender();
					// Its notice already carried the reply: with the board open, it is not unread after it closes.
					watcher.takeUnreadReplies(desk);
				} catch {
					// A locked desk: the next tick tries again.
				}
			}, BOARD_REFRESH_MS);
			timer.unref?.();
			return board;
		});
		if (!action) return;
		if (action.kind === "close") {
			if (action.clear) ctx.ui.notify(DESK_CLEAR_TEXT, "info");
			return;
		}
		if (action.kind === "workstream") {
			selectedWorkstream = action.name;
			view = "overview";
			await editWorkstream(ctx, desk, action);
			continue;
		}
		selectedId = action.id;
		view = "decisions";
		const revision = shown?.decisions.find((d) => d.id === action.id)?.revision ?? "";
		await act(ctx, desk, action, sessionId, revision);
		// After a decision is resolved, the board closes by itself once nothing is
		// left to decide and nothing can be undone.
		if (action.kind === "answer" || action.kind === "type" || action.kind === "withdraw") closeWhenClear = true;
	}
}

/** `/desk`: the board in the TUI; elsewhere (RPC hosts) the open decisions as dialogs. */
async function showDesk(ctx: ExtensionContext): Promise<void> {
	const desk = await getDesk();
	const sessionId = ctx.sessionManager.getSessionId() ?? "";
	if (isTui(ctx)) return showBoard(ctx, desk, sessionId);
	// The overview below shows the replies: they are read.
	watcher.takeUnreadReplies(desk);
	for (;;) {
		const now = desk.now();
		const decisions = deskOrder(desk.listDecisions(), now, blockingFor(desk, sessionId));
		if (decisions.length === 0) {
			// Today's done ones too: a desk with only those is not brand-new, and they are listed next.
			const workstreams = boardWorkstreamList(desk);
			const sessions = desk.listSessions();
			// A brand-new desk: say what it is for, not an empty table.
			if (workstreams.length === 0 && sessions.length <= 1) ctx.ui.notify(EMPTY_DESK_TEXT, "info");
			else ctx.ui.notify(`Nothing to decide.\n${overviewText(desk)}`, "info");
			return editWorkstreamsInDialogs(ctx, desk);
		}
		const labels = decisions.map((d) => formatDecisionLabel(desk, d, sessionId));
		const overviewLabel = formatOverviewLabel(desk.listWorkstreams(), desk.listSessions());
		const choice = await ctx.ui.select(formatDeskTitle(decisions, now), [...labels, overviewLabel]);
		if (choice === undefined) return;
		if (choice === overviewLabel) {
			ctx.ui.notify(overviewText(desk), "info");
			return editWorkstreamsInDialogs(ctx, desk);
		}
		const index = labels.indexOf(choice);
		if (index < 0) return;
		await decide(ctx, desk, decisions[index].id, sessionId);
	}
}

/**
 * Dialog hosts (no board): pick a workstream, then what to change, as the
 * board's n, b, d and c do. Escape on the change goes back to the list;
 * escape on the list leaves.
 */
async function editWorkstreamsInDialogs(ctx: ExtensionContext, desk: DeskStore): Promise<void> {
	for (;;) {
		// As the board lists them: today's done ones too, so one done by mistake can be reopened.
		const workstreams = boardWorkstreamList(desk);
		if (workstreams.length === 0) return;
		// Two names can read the same once cleaned: a suffix keeps every choice its own
		// (counting on past any label that already reads that way).
		const labels: string[] = [];
		for (const w of workstreams) {
			const base = formatWorkstreamChoice(w);
			let label = base;
			for (let n = 2; labels.includes(label); n++) label = `${base} (${n})`;
			labels.push(label);
		}
		const choice = await ctx.ui.select("Change a workstream?", labels);
		const w = choice === undefined ? undefined : workstreams[labels.indexOf(choice)];
		if (!w) return;
		const role = trackerRole(desk, w);
		// A done one takes only reopen and ask, as its board row does: next or blocked would reopen it unasked.
		const edits: { label: string; edit: WorkstreamEdit }[] =
			w.status === "done"
				? [{ label: REOPEN_LABEL, edit: "done" }]
				: [
						{ label: NEXT_LABEL, edit: "next" },
						{ label: BLOCKED_LABEL, edit: "blocked" },
						{ label: DONE_LABEL, edit: "done" },
					];
		if (role !== undefined) edits.push({ label: `Ask the ${quote(role)} session`, edit: "ask" });
		else if (w.asked !== undefined) edits.push({ label: TAKE_BACK_LABEL, edit: "ask" });
		const pick = await ctx.ui.select(`Workstream ${quote(w.name)}`, [...edits.map((e) => e.label), BACK_LABEL]);
		const chosen = edits.find((e) => e.label === pick);
		if (chosen) await editWorkstream(ctx, desk, { kind: "workstream", name: w.name, edit: chosen.edit });
	}
}

/** Open the desk from `/desk` or the shortcut; errors become one notice. */
async function openDeskUi(ctx: ExtensionContext): Promise<void> {
	if (!ctx.hasUI) return;
	try {
		await showDesk(ctx);
	} catch (e) {
		ctx.ui.notify(`desk: ${safeText(errorText(e))}`, "error");
	}
}

/** `/desk export [<workstream>]`: the file's path goes to the screen only. */
async function exportWorkstreams(ctx: ExtensionContext, name: string | undefined): Promise<void> {
	const desk = await getDesk();
	try {
		const done = exportDesk(desk, ctx.cwd, name, ctx.sessionManager.getSessionId() ?? "");
		const what = `${done.workstreams} workstream${done.workstreams === 1 ? "" : "s"}, ${done.decisions} decision${done.decisions === 1 ? "" : "s"}`;
		ctx.ui.notify(`Exported ${what} to ${safeText(done.path)}.`, "info");
	} catch (e) {
		if (!(e instanceof DeskError)) throw e;
		ctx.ui.notify(`desk: ${safeText(e.message)}`, "warning");
	}
}

/** `/desk bell [on|off]`: the bell is a desk setting, so one command quiets every session. */
async function setBell(ctx: ExtensionContext, value: string | undefined): Promise<void> {
	const desk = await getDesk();
	if (value === "off") desk.setMark("quiet");
	else if (value === "on") desk.clearMark("quiet");
	else if (value !== undefined) {
		ctx.ui.notify(USAGE, "warning");
		return;
	}
	ctx.ui.notify(formatBellNotice(desk.getMark("quiet") === undefined), "info");
}

export function registerDeskCommand(pi: ExtensionAPI): void {
	pi.registerShortcut(DESK_SHORTCUT, {
		description: "Open the desk: answer the decisions that wait for you",
		handler: (ctx) => openDeskUi(ctx),
	});
	pi.registerCommand(COMMAND_NAME, {
		description:
			"Answer the open decisions and see the workstreams; `/desk role <name>` names this session; `/desk wrap` wraps up the day; `/desk doctor` and `/desk export` check and save the desk",
		getArgumentCompletions: (prefix) => {
			const items = [
				{ value: ROLE_ARG, label: ROLE_ARG, description: "Name this session's role, e.g. /desk role api" },
				{
					value: BELL_ARG,
					label: BELL_ARG,
					description: "Ring the terminal bell for a new decision: /desk bell on|off (on at first)",
				},
				{
					value: WRAP_ARG,
					label: WRAP_ARG,
					description: "Ask every session to record where it stands, for tomorrow",
				},
				{
					value: DOCTOR_ARG,
					label: DOCTOR_ARG,
					description: "The desk file's health: path, schema, backups, sessions (read-only)",
				},
				{
					value: EXPORT_ARG,
					label: EXPORT_ARG,
					description: "Write a workstream (or all open ones) to Markdown: /desk export [<workstream>]",
				},
				{ value: HELP_ARG, label: HELP_ARG, description: "What each /desk form does, and the board's keys" },
			].filter((i) => i.value.startsWith(prefix.trim()));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			if (!ctx.hasUI) return;
			const words = args.trim().split(/\s+/).filter(Boolean);
			try {
				if (words.length === 0) await showDesk(ctx);
				else if (words[0] === WRAP_ARG && words.length === 1) await wrap(ctx);
				else if (words[0] === HELP_ARG && words.length === 1) ctx.ui.notify(HELP_TEXT, "info");
				else if (words[0] === DOCTOR_ARG && words.length === 1) ctx.ui.notify(await deskDoctor(), "info");
				else if (words[0] === EXPORT_ARG) {
					// A workstream name can hold spaces: everything after the word is the name.
					const name = args.trim().slice(EXPORT_ARG.length).trim();
					await exportWorkstreams(ctx, name === "" ? undefined : name);
				} else if (words[0] === BELL_ARG && words.length <= 2) await setBell(ctx, words[1]);
				else if (words[0] === ROLE_ARG && words.length === 1) {
					// Asking what it is: say it, and how to change it.
					const role = currentPresence()?.role;
					ctx.ui.notify(
						role === undefined
							? "This session has no role on the desk. /desk role <name> names it."
							: `This session's role is ${role}. /desk role <name> changes it.`,
						"info",
					);
				} else if (words[0] === ROLE_ARG) {
					// "/desk role front end" names it front-end: a role is one word, so say when it changed.
					const asked = words.slice(1).join(" ");
					const role = setPresenceRole(await getDesk().catch(() => undefined), asked);
					const base = normalizeRole(asked);
					const why = [
						...(base !== asked ? [`a role is one word of up to 32 letters, digits, ".", "_" or "-"`] : []),
						...(role !== base ? [`another session is ${base}`] : []),
					];
					const note = why.length > 0 ? ` (${why.join("; ")})` : "";
					ctx.ui.notify(`This session's role is now ${role}${note}.`, "info");
				} else ctx.ui.notify(USAGE, "warning");
			} catch (e) {
				ctx.ui.notify(`desk: ${safeText(errorText(e))}`, "error");
			}
		},
	});
}
