/**
 * mono-memory — Pi extension. Registers the `memory` tool over
 * `@hs1n/mono-memory-store` and closes the shared connection on shutdown.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { closeMemory, registerMemoryTool } from "./memory.js";

export default function (pi: ExtensionAPI): void {
	registerMemoryTool(pi);

	pi.on("session_shutdown", async () => {
		await closeMemory();
	});
}
