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

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { clean, type Decision, DeskError, type DeskStore, type Workstream } from "@hs1n/mono-desk-store";
import { getDesk, resolveAsUser, sourceFor } from "./desk.js";
import { currentPresence, setPresenceRole } from "./presence.js";

export const COMMAND_NAME = "desk";
const ROLE_ARG = "role";
const WRAP_ARG = "wrap";
const USAGE = "usage: /desk, /desk role <name>, /desk wrap";

/** The last entry of the decision list. */
export const OVERVIEW_LABEL = "Workstreams and sessions";
export const TYPE_LABEL = "Type an answer";
export const WITHDRAW_LABEL = "Withdraw";
export const CONTEXT_LABEL = "Show the full context";
export const BACK_LABEL = "Back";
/** A question in a list entry is cut to this many characters. */
const LABEL_QUESTION_MAX = 70;
/** Context longer than this is cut in the dialog; `CONTEXT_LABEL` shows all of it. */
const CONTEXT_MAX = 600;
const GONE_NOTE = "The asking session is not running. It gets your answer when that session is resumed.";

/** `/desk wrap`: one mark on the desk, which every session's watcher answers. */
async function wrap(ctx: ExtensionCommandContext): Promise<void> {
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

function cut(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** How long ago `iso` was, in the largest whole unit: `5m`, `3h`, `2d`. */
export function age(iso: string, now: Date): string {
	const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000));
	if (Number.isNaN(minutes)) return "?";
	if (minutes < 60) return `${minutes}m`;
	if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
	return `${Math.floor(minutes / (24 * 60))}d`;
}

/** Who asked: the live asking session's role, `an ended session`, or the cleaned source tag. */
function asker(desk: DeskStore, d: Decision, liveIds: ReadonlySet<string>): { name: string; gone: boolean } {
	if (!d.source.startsWith("pi:")) return { name: clean(d.source), gone: false };
	const id = d.source.slice(3);
	if (!liveIds.has(id)) return { name: "an ended session", gone: true };
	return { name: desk.sessionForSource(d.source)?.role ?? "a Pi session", gone: false };
}

function liveSessionIds(desk: DeskStore): Set<string> {
	return new Set(desk.listSessions().map((s) => s.id));
}

/** One list entry. The id keeps two equal questions apart. */
function decisionLabel(desk: DeskStore, d: Decision, liveIds: ReadonlySet<string>): string {
	return `#${d.id} ${cut(clean(d.question), LABEL_QUESTION_MAX)} (${asker(desk, d, liveIds).name})`;
}

const WORKSTREAM_ORDER: Record<Workstream["status"], number> = { blocked: 0, waiting: 1, active: 2, done: 3 };

/** The workstreams (blocked first) and the live sessions, as one notice. */
export function formatOverview(desk: DeskStore): string {
	const decisions = desk.listDecisions();
	const workstreams = [...desk.listWorkstreams()].sort(
		(a, b) => WORKSTREAM_ORDER[a.status] - WORKSTREAM_ORDER[b.status],
	);
	const sessions = desk.listSessions();
	const me = currentPresence();
	const lines = [
		`Desk: ${decisions.length} to decide, ${workstreams.length} workstreams, ${sessions.length} sessions`,
	];
	if (sessions.length > 0) lines.push("", "Sessions:");
	for (const s of sessions) {
		const toDecide = decisions.filter((d) => d.source === sourceFor(s.id)).length;
		const mark = s.id === me?.sessionId ? "*" : " ";
		lines.push(`${mark} ${s.role.padEnd(12)} ${s.status.padEnd(7)}${toDecide > 0 ? ` ! ${toDecide}` : ""}`.trimEnd());
	}
	lines.push("", "Workstreams:");
	if (workstreams.length === 0) lines.push("  none");
	for (const w of workstreams) {
		const parts = [`  ${w.status.padEnd(7)} ${clean(w.name)}`];
		if (w.next) parts.push(`next: ${clean(w.next)}`);
		if (w.blockedOn) parts.push(`blocked on: ${clean(w.blockedOn)}`);
		parts.push(`updated ${w.updatedAt.slice(0, 10)}`);
		lines.push(parts.join(" · "));
	}
	return lines.join("\n");
}

/** The dialog title for one decision. The first line holds no desk text but the asker's role. */
function decisionTitle(desk: DeskStore, d: Decision, liveIds: ReadonlySet<string>): string {
	const who = asker(desk, d, liveIds);
	const lines = [`Decision #${d.id} from ${who.name}, ${age(d.createdAt, desk.now())} ago`, "", clean(d.question)];
	if (d.context) lines.push("", `Context: ${cut(clean(d.context), CONTEXT_MAX)}`);
	const meta: string[] = [];
	if (d.requester) meta.push(`requester: ${clean(d.requester)}`);
	if (d.dueAt) meta.push(`due: ${d.dueAt}`);
	if (d.workstream) meta.push(`workstream: ${clean(d.workstream)}`);
	if (meta.length > 0) lines.push("", meta.join(" · "));
	if (who.gone) lines.push("", GONE_NOTE);
	return lines.join("\n");
}

/** Write the user's answer or withdrawal; false when the store refused it. */
function record(
	ctx: ExtensionCommandContext,
	desk: DeskStore,
	d: Decision,
	resolution: { answer: string } | { withdraw: true },
	gone: boolean,
): boolean {
	try {
		resolveAsUser(desk, d.id, resolution);
	} catch (e) {
		if (!(e instanceof DeskError)) throw e;
		const elsewhere = desk.getDecision(d.id).status !== "open" ? " It was resolved elsewhere." : "";
		ctx.ui.notify(`#${d.id} was not changed: ${clean(e.message)}.${elsewhere}`, "warning");
		return false;
	}
	const done = "answer" in resolution ? `Answered #${d.id}.` : `Withdrew #${d.id}.`;
	const next = !d.source.startsWith("pi:")
		? ""
		: gone
			? " The asking session gets it when it is resumed."
			: " The asking session gets it now.";
	ctx.ui.notify(`${done}${next}`, "info");
	return true;
}

/**
 * One decision: pick an option, type an answer, or withdraw. Returns when done
 * or on Back. A refused write (too long, or resolved elsewhere) shows the
 * decision again; one resolved elsewhere then returns.
 */
async function decide(ctx: ExtensionCommandContext, desk: DeskStore, id: number): Promise<void> {
	for (;;) {
		const d = desk.getDecision(id);
		if (d.status !== "open") {
			ctx.ui.notify(`#${id} is already ${d.status}.`, "info");
			return;
		}
		const liveIds = liveSessionIds(desk);
		const gone = asker(desk, d, liveIds).gone;
		const labels = d.options.map((o, i) => `${i + 1}. ${clean(o)}`);
		const fixed = [TYPE_LABEL, WITHDRAW_LABEL];
		if (d.context && clean(d.context).length > CONTEXT_MAX) fixed.push(CONTEXT_LABEL);
		fixed.push(BACK_LABEL);
		const choice = await ctx.ui.select(decisionTitle(desk, d, liveIds), [...labels, ...fixed]);
		if (choice === undefined || choice === BACK_LABEL) return;
		if (choice === CONTEXT_LABEL) {
			ctx.ui.notify(`Context of #${d.id}: ${clean(d.context ?? "")}`, "info");
			continue;
		}
		let resolution: { answer: string } | { withdraw: true };
		if (choice === WITHDRAW_LABEL) resolution = { withdraw: true };
		else if (choice === TYPE_LABEL) {
			const typed = (await ctx.ui.input(`Your answer to #${d.id}`, "answer"))?.trim();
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

/** `/desk`: the open decisions, then one of them or the overview. */
async function showDesk(ctx: ExtensionCommandContext): Promise<void> {
	const desk = await getDesk();
	for (;;) {
		const decisions = desk.listDecisions();
		if (decisions.length === 0) {
			ctx.ui.notify(`Nothing to decide.\n${formatOverview(desk)}`, "info");
			return;
		}
		const liveIds = liveSessionIds(desk);
		const labels = decisions.map((d) => decisionLabel(desk, d, liveIds));
		const choice = await ctx.ui.select(`Desk: ${decisions.length} to decide`, [...labels, OVERVIEW_LABEL]);
		if (choice === undefined) return;
		if (choice === OVERVIEW_LABEL) {
			ctx.ui.notify(formatOverview(desk), "info");
			return;
		}
		const index = labels.indexOf(choice);
		if (index < 0) return;
		await decide(ctx, desk, decisions[index].id);
	}
}

export function registerDeskCommand(pi: ExtensionAPI): void {
	pi.registerCommand(COMMAND_NAME, {
		description:
			"Answer the open decisions and see the workstreams; `/desk role <name>` names this session; `/desk wrap` wraps up the day",
		getArgumentCompletions: (prefix) => {
			const items = [
				{ value: ROLE_ARG, label: ROLE_ARG, description: "Name this session's role, e.g. /desk role api" },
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
				else if (words[0] === ROLE_ARG && words.length === 2) {
					const role = setPresenceRole(await getDesk().catch(() => undefined), words[1]);
					ctx.ui.notify(`This session's role is now ${role}.`, "info");
				} else ctx.ui.notify(USAGE, "warning");
			} catch (e) {
				ctx.ui.notify(`desk: ${errorText(e)}`, "error");
			}
		},
	});
}
