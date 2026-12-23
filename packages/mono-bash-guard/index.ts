/**
 * mono-bash-guard — Pi extension
 *
 * Registers two hooks for the main session. `before_agent_start` adds the
 * guard's rules to the system prompt, so the model plans commands inside the
 * project. `tool_call` blocks a `bash`, `edit` or `write` call that matches the
 * deny list or reaches outside the project root, before it runs. The rules are
 * the ones the `worker` child guard uses (@hs1n/mono-guard-rules); the switch
 * lives in ~/.config/mono-bash-guard/config.json and is read fresh.
 */

import { type ExtensionAPI, isToolCallEventType, type ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { checkToolCall } from "@hs1n/mono-guard-rules";
import { configPath } from "@hs1n/rpiv-config";
import { loadBashGuardConfig } from "./config.js";

const HOW_TO_TURN_OFF = `If the user wants this, they run it. To turn the guard off, set "enabled": false in ${configPath("mono-bash-guard")}.`;

/** The system-prompt guideline that tells the model the rules before it acts. */
export const GUARD_GUIDELINE =
	"Stay inside the project root: the bash guard blocks `git push`, privilege commands (`sudo`), `rm` of a path outside the project root, a write redirect or `tee` outside it or into `.git/`, a pipe into a shell, and any command or path it cannot parse. An `edit` or `write` of a path outside the project root or inside `.git/` is blocked as well. A redirect or `tee` may write the system temp folder and `/dev/null`; an `edit` or `write` must stay inside the project. When a call is blocked, do not retry it another way; tell the user what you need and why.";

function blockReason(reason: string): string {
	return `The bash guard blocked this call: ${reason}. ${HOW_TO_TURN_OFF}`;
}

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

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event) => {
		if (!loadBashGuardConfig().enabled) return;
		const guidelines = event.systemPromptOptions.promptGuidelines;
		if (!guidelines.includes(GUARD_GUIDELINE)) guidelines.push(GUARD_GUIDELINE);
	});

	pi.on("tool_call", async (event, ctx) => {
		if (!loadBashGuardConfig().enabled) return undefined;
		const guarded = guardedInput(event);
		if (!guarded) return undefined;
		const verdict = checkToolCall(guarded.toolName, guarded.input, ctx.cwd);
		if (verdict.ok) return undefined;
		return { block: true, reason: blockReason(verdict.reason) };
	});
}
