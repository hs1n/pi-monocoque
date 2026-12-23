/**
 * handlers — mid-session lifecycle handlers. The reconcileAdvisorTool hub is
 * the one writer of the advisor tool's active-tool state: callers pass the
 * intent (`active`) and optional transition notices, and the three
 * register*Handler functions wire it to before_agent_start, model_select and
 * thinking_level_select.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { modelKey } from "@hs1n/rpiv-config";
import { ADVISOR_TOOL_NAME, MSG_ADVISOR_DISABLED, msgAdvisorRestored } from "./messages.js";
import { isExecutorBlocked, isModelBlocked } from "./policy.js";
import { getAdvisorEffort, getAdvisorModel } from "./state.js";

interface ReconcileNotify {
	/** Shown when the tool is stripped (executor became blocked). */
	disabled: string;
	/** Shown when the tool is re-added (executor became unblocked). */
	restored: string;
}

// Ensure the advisor tool's active state matches the explicit intent, with an
// optional notify on a transition. Reads and writes the active-tool list here,
// so the lifecycle handlers, `/advisor` enable/disable and session restore never
// touch it directly.
export function reconcileAdvisorTool(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	opts: { active: boolean; notify?: ReconcileNotify },
): void {
	const current = pi.getActiveTools();
	const hasTool = current.includes(ADVISOR_TOOL_NAME);
	if (!opts.active && hasTool) {
		pi.setActiveTools(current.filter((n) => n !== ADVISOR_TOOL_NAME));
		if (opts.notify && ctx.hasUI) ctx.ui.notify(opts.notify.disabled, "info");
	} else if (opts.active && !hasTool) {
		pi.setActiveTools([...current, ADVISOR_TOOL_NAME]);
		if (opts.notify && ctx.hasUI) ctx.ui.notify(opts.notify.restored, "info");
	}
}

export function registerAdvisorBeforeAgentStart(pi: ExtensionAPI): void {
	pi.on("before_agent_start", async (_event, ctx) => {
		// No model → blocked (strip); model present → defer to the executor
		// blocklist. Routes through the reconcile hub so all strip/add logic
		// lives in one place rather than re-inlining the filter here.
		const blocked = !getAdvisorModel() || isExecutorBlocked(ctx, pi.getThinkingLevel());
		reconcileAdvisorTool(pi, ctx, { active: !blocked });
	});
}

export function registerModelSelectHandler(pi: ExtensionAPI): void {
	pi.on("model_select", async (event, ctx) => {
		// session_start restore path is owned by restoreAdvisorState — it already
		// activates the tool and notifies. Skipping "restore" here prevents a
		// duplicate notification on initial model load.
		if (event.source === "restore") return;

		const advisor = getAdvisorModel();
		if (!advisor) return;

		reconcileAdvisorTool(pi, ctx, {
			active: !isModelBlocked(event.model, pi.getThinkingLevel()),
			notify: {
				disabled: `Advisor disabled for ${modelKey(event.model)}`,
				restored: msgAdvisorRestored(modelKey(advisor), getAdvisorEffort()),
			},
		});
	});
}

export function registerThinkingLevelSelectHandler(pi: ExtensionAPI): void {
	pi.on("thinking_level_select", async (event, ctx) => {
		const advisor = getAdvisorModel();
		if (!advisor) return;

		// `blocked === true` implies a defined model (isModelBlocked returns false
		// for undefined), so the MSG_ADVISOR_DISABLED fallback is unreachable — it
		// only keeps the disabled string total without a non-null assertion on the model.
		const model = ctx?.model;
		reconcileAdvisorTool(pi, ctx, {
			active: !isModelBlocked(model, event.level),
			notify: {
				disabled: model ? `Advisor disabled for ${modelKey(model)}` : MSG_ADVISOR_DISABLED,
				restored: msgAdvisorRestored(modelKey(advisor), getAdvisorEffort()),
			},
		});
	});
}
