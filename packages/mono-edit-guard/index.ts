/**
 * mono-edit-guard — Pi extension
 *
 * Registers two hooks. `before_agent_start` adds the current limits to the
 * system prompt, so the model splits a change before it writes. `tool_call`
 * still blocks an `edit` or `write` call that is too large or that contains a
 * long run of repeated lines. The limits live in
 * ~/.config/mono-edit-guard/config.json and are read fresh.
 */

import { type ExtensionAPI, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { loadEditGuardLimits } from "./config.js";
import { checkEditInput, checkWriteInput, type GuardVerdict, guardGuideline } from "./guard.js";

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event) => {
		const guideline = guardGuideline(loadEditGuardLimits());
		const guidelines = event.systemPromptOptions.promptGuidelines;
		if (!guidelines.includes(guideline)) guidelines.push(guideline);
	});

	pi.on("tool_call", async (event) => {
		let verdict: GuardVerdict | undefined;
		if (isToolCallEventType("edit", event)) verdict = checkEditInput(event.input, loadEditGuardLimits());
		else if (isToolCallEventType("write", event)) verdict = checkWriteInput(event.input, loadEditGuardLimits());
		if (!verdict || verdict.ok) return undefined;
		return { block: true, reason: verdict.reason };
	});
}
