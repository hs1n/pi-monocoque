/**
 * `/desk` — the desk from inside Pi.
 *
 * - `/desk` shows the open decisions and live workstreams.
 * - `/desk role <name>` names this session's role, shown in its pane title and
 *   in `desk jump`.
 * - `/desk wrap` asks every running session, after confirming, to record where
 *   its work stands for tomorrow; `desk brief` shows it in the morning.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { clean } from "@hs1n/mono-desk-store";
import { getDesk, sourceFor } from "./desk.js";
import { currentPresence, setPresenceRole } from "./presence.js";

export const COMMAND_NAME = "desk";
const ROLE_ARG = "role";
const WRAP_ARG = "wrap";
const USAGE = "usage: /desk, /desk role <name>, /desk wrap";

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
	ctx.ui.notify(`Asked ${who} to wrap up. Tomorrow, prefix + B (or desk brief) shows where you left off.`, "info");
}

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

async function showDesk(ctx: ExtensionCommandContext): Promise<void> {
	const desk = await getDesk();
	const decisions = desk.listDecisions();
	const workstreams = desk.listWorkstreams();
	const sessions = desk.listSessions();
	const me = currentPresence();
	const lines = [
		`Desk: ${decisions.length} to decide, ${workstreams.length} workstreams, ${sessions.length} sessions`,
	];
	for (const s of sessions) {
		const waiting = decisions.filter((d) => d.source === sourceFor(s.id)).length;
		const mark = s.id === me?.sessionId ? "*" : " ";
		lines.push(`${mark} ${s.role.padEnd(12)} ${s.status.padEnd(7)}${waiting > 0 ? ` ! ${waiting}` : ""}`);
	}
	for (const d of decisions) {
		const role = desk.sessionForSource(d.source)?.role;
		lines.push(`! #${d.id} ${clean(d.question)}${role ? ` (${role})` : ""}`);
	}
	for (const w of workstreams) {
		lines.push(`  ${w.status.padEnd(7)} ${clean(w.name)}${w.next ? ` · next: ${clean(w.next)}` : ""}`);
	}
	if (decisions.length > 0) lines.push("Answer them with prefix + D in tmux, or `desk triage`.");
	ctx.ui.notify(lines.join("\n"), "info");
}

export function registerDeskCommand(pi: ExtensionAPI): void {
	pi.registerCommand(COMMAND_NAME, {
		description: "Show the desk and its sessions; `/desk role <name>` names this one; `/desk wrap` wraps up the day",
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
