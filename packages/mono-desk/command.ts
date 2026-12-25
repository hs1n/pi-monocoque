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
import { type Decision, DeskError, type DeskStore } from "@hs1n/mono-desk-store";
import { getDesk } from "./desk.js";
import { currentPresence, setPresenceRole } from "./presence.js";
import {
	contextIsLong,
	describeAsker,
	formatContextNotice,
	formatDecisionDetail,
	formatDecisionLabel,
	formatOptions,
	formatOverview,
	formatRefusedNotice,
	formatResolutionNotice,
	safeText,
} from "./render.js";
import { watcher } from "./watcher.js";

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

function overviewText(desk: DeskStore): string {
	return formatOverview({
		decisions: desk.listDecisions(),
		workstreams: desk.listWorkstreams(),
		sessions: desk.listSessions(),
		meSessionId: currentPresence()?.sessionId,
	});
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
		watcher.resolveAsUser(desk, d.id, resolution);
	} catch (e) {
		if (!(e instanceof DeskError)) throw e;
		const elsewhere = desk.getDecision(d.id).status !== "open";
		ctx.ui.notify(formatRefusedNotice(d.id, e.message, elsewhere), "warning");
		return false;
	}
	ctx.ui.notify(formatResolutionNotice(d, resolution, gone), "info");
	return true;
}

/**
 * One decision: pick an option, type an answer, or withdraw. Returns when done
 * or on Back. A refused write (too long, or resolved elsewhere) shows the
 * decision again; one resolved elsewhere then returns.
 */
async function decide(ctx: ExtensionCommandContext, desk: DeskStore, id: number, sessionId: string): Promise<void> {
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
	const sessionId = ctx.sessionManager.getSessionId() ?? "";
	for (;;) {
		const decisions = desk.listDecisions();
		if (decisions.length === 0) {
			ctx.ui.notify(`Nothing to decide.\n${overviewText(desk)}`, "info");
			return;
		}
		const labels = decisions.map((d) => formatDecisionLabel(desk, d, sessionId));
		const choice = await ctx.ui.select(`Desk: ${decisions.length} to decide`, [...labels, OVERVIEW_LABEL]);
		if (choice === undefined) return;
		if (choice === OVERVIEW_LABEL) {
			ctx.ui.notify(overviewText(desk), "info");
			return;
		}
		const index = labels.indexOf(choice);
		if (index < 0) return;
		await decide(ctx, desk, decisions[index].id, sessionId);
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
				ctx.ui.notify(`desk: ${safeText(errorText(e))}`, "error");
			}
		},
	});
}
