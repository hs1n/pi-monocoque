/**
 * `/desk` — the desk from inside Pi.
 *
 * - `/desk` shows the open decisions and live workstreams.
 * - `/desk setup` links the `desk` CLI into `~/.local/bin` and adds the managed
 *   block to the tmux config, after showing the exact change and asking.
 * - `/desk setup remove` takes both out again. The desk data is never touched.
 * - `/desk role <name>` names this session's role, shown in its pane title and
 *   in `desk jump`.
 * - `/desk wrap` asks every running session, after confirming, to record where
 *   its work stands for tomorrow; `desk brief` shows it in the morning.
 *
 * The extension knows where its sibling package is, so the user never has to
 * find the repo checkout to set up tmux.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
	applyRemove,
	applySetup,
	clean,
	describeRemove,
	describeSetup,
	isUpToDate,
	planRemove,
	planSetup,
	reloadTmux,
} from "@hs1n/mono-desk-store";
import { getDesk, sourceFor } from "./desk.js";
import { currentPresence, setPresenceRole } from "./presence.js";

export const COMMAND_NAME = "desk";
const SETUP_ARG = "setup";
const REMOVE_ARG = "remove";
const ROLE_ARG = "role";
const WRAP_ARG = "wrap";
const USAGE = "usage: /desk, /desk role <name>, /desk wrap, /desk setup, /desk setup remove";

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

async function setup(ctx: ExtensionCommandContext): Promise<void> {
	const plan = planSetup();
	const description = describeSetup(plan).join("\n");
	if (isUpToDate(plan)) {
		ctx.ui.notify(description, "info");
		return;
	}
	if (!(await ctx.ui.confirm("Set up desk for tmux?", description))) {
		ctx.ui.notify("desk setup: nothing changed", "info");
		return;
	}
	const done = applySetup(plan);
	ctx.ui.notify([...done, reloadTmux(plan.tmuxConf)].join("\n"), "info");
}

async function remove(ctx: ExtensionCommandContext): Promise<void> {
	const plan = planRemove();
	const description = describeRemove(plan).join("\n");
	if (!plan.removeLink && !plan.removeBlock) {
		ctx.ui.notify(description, "info");
		return;
	}
	if (!(await ctx.ui.confirm("Remove desk from tmux?", description))) {
		ctx.ui.notify("desk setup: nothing changed", "info");
		return;
	}
	const done = applyRemove(plan);
	if (plan.removeBlock) done.push(reloadTmux(plan.tmuxConf));
	ctx.ui.notify(done.join("\n"), "info");
}

export function registerDeskCommand(pi: ExtensionAPI): void {
	pi.registerCommand(COMMAND_NAME, {
		description:
			"Show the desk and its sessions; `/desk role <name>` names this one; `/desk wrap` wraps up the day; `/desk setup` adds it to tmux",
		getArgumentCompletions: (prefix) => {
			const items = [
				{ value: ROLE_ARG, label: ROLE_ARG, description: "Name this session's role, e.g. /desk role api" },
				{
					value: WRAP_ARG,
					label: WRAP_ARG,
					description: "Ask every session to record where it stands, for tomorrow",
				},
				{ value: SETUP_ARG, label: SETUP_ARG, description: "Link the desk CLI and add it to your tmux config" },
				{
					value: `${SETUP_ARG} ${REMOVE_ARG}`,
					label: `${SETUP_ARG} ${REMOVE_ARG}`,
					description: "Undo desk setup",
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
				else if (words[0] === SETUP_ARG && words.length === 1) await setup(ctx);
				else if (words[0] === SETUP_ARG && words[1] === REMOVE_ARG && words.length === 2) await remove(ctx);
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
