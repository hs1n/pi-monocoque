/**
 * mono-memory — Pi extension. Registers the `memory` tool and `/memory`
 * command over `@hs1n/mono-memory-store`, and closes the shared connection on
 * shutdown.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerMemoryCommand } from "./command.js";
import { closeMemory, registerMemoryTool } from "./memory.js";

export default function (pi: ExtensionAPI): void {
	registerMemoryTool(pi);
	registerMemoryCommand(pi);

	pi.on("session_shutdown", async () => {
		await closeMemory();
	});
}
