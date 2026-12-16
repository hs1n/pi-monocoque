/**
 * worker-guard — the inline extension that guards a `worker` child session.
 *
 * The command and path rules live in `@hs1n/mono-guard-rules`, shared with
 * `mono-bash-guard`. This file owns only the worker-specific wording and the
 * `"workerGuard": false` switch in models.json.
 */

import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import { checkToolCall } from "@hs1n/mono-guard-rules";
import { configPath } from "@hs1n/rpiv-config";
import { CONFIG_FILE, CONFIG_NAME } from "./config.js";

export const WORKER_GUARD_EXTENSION_NAME = "mono-subagent-worker-guard";

const HOW_TO_TURN_OFF = `If the user wants this, they run it. To turn the guard off, set "workerGuard": false in ${configPath(CONFIG_NAME, CONFIG_FILE)}.`;

/** The inline extension that guards a worker child session. */
export function workerGuard(cwd: string): InlineExtension {
	return {
		name: WORKER_GUARD_EXTENSION_NAME,
		hidden: true,
		factory: (pi: ExtensionAPI) => {
			pi.on("tool_call", async (event) => {
				const verdict = checkToolCall(event.toolName, event.input, cwd);
				if (verdict.ok) return undefined;
				return { block: true, reason: `The worker guard blocked this call: ${verdict.reason}. ${HOW_TO_TURN_OFF}` };
			});
		},
	};
}
