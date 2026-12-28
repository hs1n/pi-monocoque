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
 *
 * The user writes here as the user (`answeredBy: "user"`), also for decisions
 * other sessions raised: that is what the desk is for. The tool's rule that an
 * agent cannot settle another session's decision is not changed by this.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Decision, DeskError, type DeskStore } from "@hs1n/mono-desk-store";
import { type BoardAction, type BoardView, DeskBoard } from "./board.js";
import { getDesk } from "./desk.js";
import { currentPresence, setPresenceRole } from "./presence.js";
import {
	type BoardSnapshot,
	boardDecision,
	boardResolved,
	boardUndo,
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
	formatOptions,
	formatOverview,
	formatOverviewLabel,
	formatRefusedNotice,
	formatResolutionNotice,
	formatSnoozeNotice,
	formatUndoNotice,
	formatUndoRefusedNotice,
	isBlocking,
	isSnoozed,
	localDayStart,
	safeText,
	tomorrowMorning,
} from "./render.js";
import { watcher } from "./watcher.js";

export const COMMAND_NAME = "desk";
const ROLE_ARG = "role";
const WRAP_ARG = "wrap";
const BELL_ARG = "bell";
const USAGE = "usage: /desk, /desk role <name>, /desk bell [on|off], /desk wrap";

/** The last entry of the decision list starts with this; counts follow. */
export const OVERVIEW_LABEL = "Workstreams and sessions";
/** The shortcut that opens the desk, like `/desk`. */
export const DESK_SHORTCUT = "alt+k";
/** What an empty desk says, so a first look explains what the desk is for. */
export const EMPTY_DESK_TEXT =
	"Nothing to decide. When an agent needs a choice only you can make, it lands here and in the footer of every Pi session; answer it with /desk or alt+k, and the session that asked carries on.";
export const TYPE_LABEL = "Type an answer";
export const WITHDRAW_LABEL = "Withdraw";
export const CONTEXT_LABEL = "Show the full context";
export const BACK_LABEL = "Back";

/** `/desk wrap`: one mark on the desk, which every session's watcher answers. */
async function wrap(ctx: ExtensionContext): Promise<void> {
	const desk = await getDesk();
	const roles = desk.listSessions().map((s) => s.role);
	const who = roles.length > 0 ? `${roles.length} running session(s): ${roles.join(", ")}` : "this session";
	const ok = await ctx.ui.confirm(
		"Wrap up for the day?",
		`Ask ${who} to record where their work stands (status, next step, blocker) and list what still waits for you. They stop starting new work.`,
	);
	if (!ok) return;
	desk.setMark("wrap");
	ctx.ui.notify(`Asked ${who} to wrap up. Tomorrow, /desk shows where you left off.`, "info");
}

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

function overviewText(desk: DeskStore): string {
	return formatOverview({
		decisions: desk.listDecisions(),
		workstreams: desk.listWorkstreams(),
		sessions: desk.listSessions(),
		meSessionId: currentPresence()?.sessionId,
		now: desk.now(),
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
	ctx.ui.notify(formatResolutionNotice(d, resolution, gone, (ctx as { mode?: string }).mode === "tui"), "info");
	return true;
}

/**
 * One decision: pick an option, type an answer, or withdraw. Returns when done
 * or on Back. A refused write (too long, or resolved elsewhere) shows the
 * decision again; one resolved elsewhere then returns.
 */
async function decide(ctx: ExtensionContext, desk: DeskStore, id: number, sessionId: string): Promise<void> {
	for (;;) {
		const d = desk.getDecision(id);
		if (d.status !== "open") {
			ctx.ui.notify(`#${id} is already ${d.status}.`, "info");
			return;
		}
		const gone = describeAsker(desk, d.source, sessionId).gone;
		const labels = formatOptions(d);
		const fixed = [TYPE_LABEL, WITHDRAW_LABEL];
		if (d.context && contextIsLong(d)) fixed.push(CONTEXT_LABEL);
		fixed.push(BACK_LABEL);
		const choice = await ctx.ui.select(formatDecisionDetail(desk, d, sessionId), [...labels, ...fixed]);
		if (choice === undefined || choice === BACK_LABEL) return;
		if (choice === CONTEXT_LABEL) {
			ctx.ui.notify(formatContextNotice(d), "info");
			continue;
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
		if (record(ctx, desk, d, resolution, gone)) return;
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
	};
	const undo = boardUndo(resolved, now);
	if (undo) snapshot.undo = undo;
	if (decisions.length === 0 && desk.listWorkstreams().length === 0 && desk.listSessions().length <= 1) {
		snapshot.empty = EMPTY_DESK_TEXT;
	}
	return snapshot;
}

/** Record what the board chose. Typing and withdrawing ask first, outside the board. */
async function act(ctx: ExtensionContext, desk: DeskStore, action: BoardAction, sessionId: string): Promise<void> {
	if (action.kind === "close") return;
	if (action.kind === "askBack") {
		const d = desk.getDecision(action.id);
		const asker = displayAsker(describeAsker(desk, d.source, sessionId), d);
		const question = (await ctx.ui.input(formatAskBackPrompt(d, asker), "question"))?.trim();
		if (!question) return;
		try {
			desk.askBack(d.id, question);
			watcher.refresh(desk);
			ctx.ui.notify(formatAskedBackNotice(d, asker), "info");
		} catch (e) {
			if (!(e instanceof DeskError)) throw e;
			ctx.ui.notify(`desk: ${safeText(e.message)}`, "warning");
		}
		return;
	}
	if (action.kind === "snooze") {
		try {
			const d = desk.getDecision(action.id);
			const now = desk.now();
			const until = isSnoozed(d, now)
				? undefined
				: (action.tomorrow ? tomorrowMorning(now) : new Date(now.getTime() + SNOOZE_MS)).toISOString();
			const after = desk.snoozeDecision(action.id, until);
			watcher.refresh(desk);
			ctx.ui.notify(formatSnoozeNotice(after), "info");
		} catch (e) {
			if (!(e instanceof DeskError)) throw e;
			ctx.ui.notify(`desk: ${safeText(e.message)}`, "warning");
		}
		return;
	}
	if (action.kind === "undo") {
		try {
			watcher.undoAsUser(desk, action.id);
			ctx.ui.notify(formatUndoNotice(action.id), "info");
		} catch (e) {
			if (!(e instanceof DeskError)) throw e;
			ctx.ui.notify(formatUndoRefusedNotice(action.id), "warning");
		}
		return;
	}
	const d = desk.getDecision(action.id);
	if (d.status !== "open") {
		ctx.ui.notify(`#${d.id} is already ${d.status}.`, "info");
		return;
	}
	const gone = describeAsker(desk, d.source, sessionId).gone;
	if (action.kind === "answer") {
		const answer = d.options[action.option];
		if (answer !== undefined) record(ctx, desk, d, { answer }, gone);
	} else if (action.kind === "type") {
		const typed = (await ctx.ui.input(formatAnswerPrompt(d), "answer"))?.trim();
		if (typed) record(ctx, desk, d, { answer: typed }, gone);
	} else if (await ctx.ui.confirm(`Withdraw #${d.id}?`, "The asking session is told it was withdrawn.")) {
		record(ctx, desk, d, { withdraw: true }, gone);
	}
}

/** `s` on the board puts a decision off for this long. */
const SNOOZE_MS = 60 * 60 * 1000;

/** The open board reads the desk this often: the undo countdown counts seconds. */
const BOARD_REFRESH_MS = 1000;

/** Said when the board closes because nothing is left to decide. */
export const DESK_CLEAR_TEXT = "The desk is clear: nothing left to decide.";

/**
 * The TUI board: mounted, acted on, mounted again until closed. While open it
 * reads the desk every watcher tick, so an answer from another process or a
 * new decision shows without reopening it.
 */
async function showBoard(ctx: ExtensionContext, desk: DeskStore, sessionId: string): Promise<void> {
	let selectedId: number | undefined;
	let view: BoardView = "decisions";
	let closeWhenClear = false;
	for (;;) {
		const action = await ctx.ui.custom<BoardAction>((tui, theme, _keys, done) => {
			let timer: ReturnType<typeof setInterval> | undefined;
			const finish = (a: BoardAction) => {
				if (timer) clearInterval(timer);
				done(a);
			};
			const board = new DeskBoard(boardSnapshot(desk, sessionId), theme, finish, {
				selectedId,
				view,
				closeWhenClear,
			});
			timer = setInterval(() => {
				try {
					board.update(boardSnapshot(desk, sessionId));
					tui.requestRender();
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
		selectedId = action.id;
		view = "decisions";
		await act(ctx, desk, action, sessionId);
		// The last one decided: the board closes by itself once it can no longer be undone.
		closeWhenClear = true;
	}
}

/** `/desk`: the board in the TUI; elsewhere (RPC hosts) the open decisions as dialogs. */
async function showDesk(ctx: ExtensionContext): Promise<void> {
	const desk = await getDesk();
	const sessionId = ctx.sessionManager.getSessionId() ?? "";
	if ((ctx as { mode?: string }).mode === "tui") return showBoard(ctx, desk, sessionId);
	for (;;) {
		const now = desk.now();
		const decisions = deskOrder(desk.listDecisions(), now, blockingFor(desk, sessionId));
		if (decisions.length === 0) {
			const workstreams = desk.listWorkstreams();
			const sessions = desk.listSessions();
			// A brand-new desk: say what it is for, not an empty table.
			if (workstreams.length === 0 && sessions.length <= 1) ctx.ui.notify(EMPTY_DESK_TEXT, "info");
			else ctx.ui.notify(`Nothing to decide.\n${overviewText(desk)}`, "info");
			return;
		}
		const labels = decisions.map((d) => formatDecisionLabel(desk, d, sessionId));
		const overviewLabel = formatOverviewLabel(desk.listWorkstreams(), desk.listSessions());
		const choice = await ctx.ui.select(formatDeskTitle(decisions, now), [...labels, overviewLabel]);
		if (choice === undefined) return;
		if (choice === overviewLabel) {
			ctx.ui.notify(overviewText(desk), "info");
			return;
		}
		const index = labels.indexOf(choice);
		if (index < 0) return;
		await decide(ctx, desk, decisions[index].id, sessionId);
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
			"Answer the open decisions and see the workstreams; `/desk role <name>` names this session; `/desk wrap` wraps up the day",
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
			].filter((i) => i.value.startsWith(prefix.trim()));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			if (!ctx.hasUI) return;
			const words = args.trim().split(/\s+/).filter(Boolean);
			try {
				if (words.length === 0) await showDesk(ctx);
				else if (words[0] === WRAP_ARG && words.length === 1) await wrap(ctx);
				else if (words[0] === BELL_ARG && words.length <= 2) await setBell(ctx, words[1]);
				else if (words[0] === ROLE_ARG && words.length === 2) {
					const role = setPresenceRole(await getDesk().catch(() => undefined), words[1]);
					ctx.ui.notify(`This session's role is now ${role}.`, "info");
				} else ctx.ui.notify(USAGE, "warning");
			} catch (e) {
				ctx.ui.notify(`desk: ${safeText(errorText(e))}`, "error");
			}
		},
	});
}
