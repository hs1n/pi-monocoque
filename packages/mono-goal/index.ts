/**
 * mono-goal — Pi extension. `/goal` sets a goal for the session. After each
 * settled agent run (`agent_settled`) a side model call checks the final
 * assistant output against the goal. When the goal is not achieved yet and
 * the continuation budget is not spent, the extension sends a follow-up that
 * starts another turn. The budget is `maxTurns` (default 3) continuations.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { recordSideCallUsage, resolveSideCall } from "@hs1n/mono-sidecall";
import { describeGoal, type GoalSnapshot, parseGoalCommand } from "./command.js";
import { loadGoalConfig } from "./config.js";
import { judgeGoal, lastAssistantText } from "./judge.js";

export const GOAL_COMMAND = "goal";
export const GOAL_CONTINUE_MESSAGE_TYPE = "mono-goal-continue";

function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui?.notify(message, type);
	} catch {
		// best effort: a failed notice must never break the session
	}
}

function continuePrompt(goal: GoalSnapshot, reason: string): string {
	return `Goal check: the goal is not achieved yet. Reason: ${reason}

Goal:
${goal.text}

Keep working toward the goal. Finish with your answer when you believe it is achieved.`;
}

export default function (pi: ExtensionAPI): void {
	let goal: GoalSnapshot | null = null;
	let check: { controller: AbortController } | undefined;

	const cancelCheck = () => {
		const active = check;
		check = undefined;
		active?.controller.abort();
	};

	const reset = () => {
		goal = null;
		cancelCheck();
	};

	pi.on("session_start", async () => reset());
	pi.on("session_shutdown", async () => reset());

	pi.registerCommand(GOAL_COMMAND, {
		description: "Set a goal; after each settled run an LLM check decides whether to continue",
		handler: async (args, ctx) => {
			const command = parseGoalCommand(args);
			if (command.kind === "status") {
				notify(ctx, describeGoal(goal));
				return;
			}
			if (command.kind === "clear") {
				goal = null;
				cancelCheck();
				notify(ctx, "Goal cleared");
				return;
			}
			if (command.kind === "error") {
				notify(ctx, command.message, "error");
				return;
			}
			const maxTurns = command.maxTurns ?? loadGoalConfig().maxTurns;
			cancelCheck();
			goal = { text: command.text, maxTurns, continuations: 0, status: "active" };
			const label = maxTurns === 1 ? "continuation" : "continuations";
			notify(ctx, `Goal set (max ${maxTurns} ${label}): ${command.text}`);
		},
	});

	pi.on("agent_settled", async (event, ctx) => {
		const current = goal;
		if (check || !current || current.status !== "active" || event.aborted) return;

		const output = lastAssistantText(ctx);
		if (!output) return;

		const model = ctx.model;
		if (!model) {
			notify(ctx, "Goal check skipped: no session model is selected.", "warning");
			return;
		}
		const completeSimple = resolveSideCall(ctx.modelRegistry);
		if (!completeSimple) {
			notify(ctx, "Goal check skipped: this Pi host has no model runtime.", "warning");
			return;
		}

		const controller = new AbortController();
		const mine = { controller };
		check = mine;
		try {
			const result = await judgeGoal({
				completeSimple,
				model,
				sessionId: `${ctx.sessionManager.getSessionId()}-goal`,
				goal: current.text,
				output,
				signal: controller.signal,
			});
			// Record the judge call's usage in the parent session before any drop: it
			// was billed whether or not this result still applies. Best effort only.
			if (result.report) {
				recordSideCallUsage(pi, {
					kind: "goal",
					provider: result.report.provider,
					model: result.report.model,
					usage: result.report.usage,
					note: `goal check: ${current.text}`,
				});
			}
			// The goal or session changed while the judge was running: drop this result.
			if (check !== mine || goal !== current) return;
			if (!result.ok) {
				notify(ctx, `Goal check failed: ${result.message}`, "warning");
				return;
			}

			const { achieved, reason } = result.verdict;
			if (achieved) {
				goal = null;
				notify(ctx, `Goal achieved: ${current.text}`);
				return;
			}
			if (current.continuations >= current.maxTurns) {
				current.status = "exhausted";
				const label = current.maxTurns === 1 ? "continuation" : "continuations";
				notify(ctx, `Goal not met after ${current.maxTurns} ${label}: ${reason}`, "warning");
				return;
			}

			current.continuations += 1;
			notify(ctx, `Goal not met (${current.continuations}/${current.maxTurns}): ${reason}`);
			pi.sendMessage(
				{
					customType: GOAL_CONTINUE_MESSAGE_TYPE,
					content: continuePrompt(current, reason),
					display: true,
					details: {
						goal: current.text,
						continuation: current.continuations,
						maxTurns: current.maxTurns,
						reason,
					},
				},
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		} finally {
			if (check === mine) check = undefined;
		}
	});
}
