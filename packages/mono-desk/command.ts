/**
 * `/desk` — the desk from inside Pi.
 *
 * - `/desk` shows the open decisions and live workstreams.
 * - `/desk setup` links the `desk` CLI into `~/.local/bin` and adds the managed
 *   block to the tmux config, after showing the exact change and asking.
 * - `/desk setup remove` takes both out again. The desk data is never touched.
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
import { getDesk } from "./desk.js";

export const COMMAND_NAME = "desk";
const SETUP_ARG = "setup";
const REMOVE_ARG = "remove";

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

async function showDesk(ctx: ExtensionCommandContext): Promise<void> {
	const desk = await getDesk();
	const decisions = desk.listDecisions();
	const workstreams = desk.listWorkstreams();
	const lines = [`Desk: ${decisions.length} to decide, ${workstreams.length} workstreams`];
	for (const d of decisions) lines.push(`! #${d.id} ${clean(d.question)}`);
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
		description: "Show the desk; `/desk setup` adds it to tmux (`/desk setup remove` takes it out)",
		getArgumentCompletions: (prefix) => {
			const items = [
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
				else if (words[0] === SETUP_ARG && words.length === 1) await setup(ctx);
				else if (words[0] === SETUP_ARG && words[1] === REMOVE_ARG && words.length === 2) await remove(ctx);
				else ctx.ui.notify("usage: /desk, /desk setup, /desk setup remove", "warning");
			} catch (e) {
				ctx.ui.notify(`desk: ${errorText(e)}`, "error");
			}
		},
	});
}
