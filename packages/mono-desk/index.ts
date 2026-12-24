/**
 * mono-desk — Pi extension. Registers the `desk` tool and the `/desk` command
 * (`/desk setup` wires up tmux), and watches the decisions
 * the foreground session raised so that an answer given from tmux or another
 * session starts the next turn.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerDeskCommand } from "./command.js";
import { closeDesk, registerDeskTool, startWatcher, stopWatcher } from "./desk.js";

export default function (pi: ExtensionAPI): void {
	registerDeskTool(pi);
	registerDeskCommand(pi);

	pi.on("session_start", async (_event, ctx) => {
		await startWatcher(pi, ctx.sessionManager.getSessionId() ?? "");
	});

	pi.on("session_shutdown", async () => {
		stopWatcher();
		await closeDesk();
	});
}
