/**
 * worker-guard — the inline extension that guards a `worker` child session.
 *
 * The command and path rules live in `@hs1n/mono-guard-rules`, shared with
 * `mono-bash-guard`. The edit-size/repeated-line checks are shared with
 * `mono-edit-guard` through the same library, using the same config limits.
 * This file owns only the worker-specific wording and the
 * `"workerGuard": false` switch in models.json.
 */

import {
	type ExtensionAPI,
	type InlineExtension,
	isToolCallEventType,
	type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { checkEditInput, checkToolCall, checkWriteInput, guardGuideline } from "@hs1n/mono-guard-rules";
import { configPath } from "@hs1n/rpiv-config";
import { CONFIG_FILE, CONFIG_NAME } from "./config.js";
import { loadEditGuardLimits } from "./edit-guard-limits.js";

export const WORKER_GUARD_EXTENSION_NAME = "mono-subagent-worker-guard";

const HOW_TO_TURN_OFF = `If the user wants this, they run it. To turn the guard off, set "workerGuard": false in ${configPath(CONFIG_NAME, CONFIG_FILE)}.`;

/** The guarded input of a tool call, or undefined when the call is not guarded. */
function guardedInput(
	event: ToolCallEvent,
): { toolName: "bash" | "edit" | "write"; input: Record<string, unknown> } | undefined {
	if (isToolCallEventType("bash", event)) return { toolName: "bash", input: event.input };
	if (isToolCallEventType("edit", event)) {
		return { toolName: "edit", input: event.input as unknown as Record<string, unknown> };
	}
	if (isToolCallEventType("write", event)) {
		return { toolName: "write", input: event.input as unknown as Record<string, unknown> };
	}
	return undefined;
}

/** The inline extension that guards a worker child session. */
export function workerGuard(cwd: string): InlineExtension {
	return {
		name: WORKER_GUARD_EXTENSION_NAME,
		hidden: true,
		factory: (pi: ExtensionAPI) => {
			pi.on("before_agent_start", async (event) => {
				const guideline = guardGuideline(loadEditGuardLimits());
				const guidelines = event.systemPromptOptions.promptGuidelines;
				if (!guidelines.includes(guideline)) guidelines.push(guideline);
			});

			pi.on("tool_call", async (event) => {
				const guarded = guardedInput(event);
				if (!guarded) return undefined;

				const verdict = checkToolCall(guarded.toolName, guarded.input, cwd);
				if (!verdict.ok) {
					return {
						block: true,
						reason: `The worker guard blocked this call: ${verdict.reason}. ${HOW_TO_TURN_OFF}`,
					};
				}

				if (guarded.toolName === "edit" || guarded.toolName === "write") {
					const limits = loadEditGuardLimits();
					const editVerdict =
						guarded.toolName === "edit"
							? checkEditInput(guarded.input, limits)
							: checkWriteInput(guarded.input, limits);
					if (!editVerdict.ok) return { block: true, reason: editVerdict.reason };
				}
				return undefined;
			});
		},
	};
}
