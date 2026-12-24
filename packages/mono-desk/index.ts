/**
 * mono-desk — Pi extension. Registers the `desk` tool and the `/desk` command
 * (`/desk setup` wires up tmux), and watches the decisions
 * the foreground session raised so that an answer given from tmux or another
 * session starts the next turn.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { DeskStore } from "@hs1n/mono-desk-store";
import { registerDeskCommand } from "./command.js";
import { closeDesk, getDesk, registerDeskTool, startWatcher, stopWatcher } from "./desk.js";
import { setPresenceStatus, startPresence, stopPresence } from "./presence.js";

export default function (pi: ExtensionAPI): void {
	registerDeskTool(pi);
	registerDeskCommand(pi);

	pi.on("session_start", async (_event, ctx) => {
		const sessionId = ctx.sessionManager.getSessionId() ?? "";
		if (sessionId) {
			startPresence({
				sessionId,
				sessionName: ctx.sessionManager.getSessionName?.(),
				cwd: ctx.cwd,
				env: process.env,
				setTitle:
					ctx.hasUI && typeof ctx.ui.setTitle === "function" ? (title) => ctx.ui.setTitle(title) : undefined,
			});
		}
		await startWatcher(pi, sessionId);
	});

	pi.on("agent_start", async () => {
		setPresenceStatus(await openDeskOrUndefined(), "working");
	});

	pi.on("agent_end", async () => {
		setPresenceStatus(await openDeskOrUndefined(), "idle");
	});

	pi.on("session_shutdown", async () => {
		stopWatcher();
		stopPresence(await openDeskOrUndefined());
		await closeDesk();
	});
}

/** The desk, or undefined when it cannot be opened now: presence must never fail a turn. */
async function openDeskOrUndefined(): Promise<DeskStore | undefined> {
	try {
		return await getDesk();
	} catch {
		return undefined;
	}
}
