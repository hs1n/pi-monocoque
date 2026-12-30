/**
 * mono-goal — Pi extension. `/goal` sets a goal: a title and criteria. After
 * each settled agent run (`agent_settled`) a side call to the judge model
 * gives one verdict per judgment criterion, from the evidence of that run.
 * The goal is achieved only when every criterion passes. Otherwise, while the
 * continuation budget is not spent, the extension sends a follow-up that
 * names each criterion that the agent can fix. The budget is `maxTurns`
 * (default 3). When only the user can change what is still open, the goal is
 * blocked: no follow-up is sent and the budget is not used.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { recordSideCallUsage, resolveSideCall } from "@hs1n/mono-sidecall";
import { describeGoal, type GoalSnapshot, parseGoalCommand } from "./command.js";
import { loadGoalConfig } from "./config.js";
import { type Criterion, goalText, readTicketGoal } from "./criteria.js";
import {
	allUnknown,
	buildEvidence,
	type CriterionVerdict,
	judgeGoal,
	lastAssistantText,
	readBranch,
	resolveJudgeModel,
	runEntries,
} from "./judge.js";

export const GOAL_COMMAND = "goal";
export const GOAL_CONTINUE_MESSAGE_TYPE = "mono-goal-continue";

/** A judge call that has not answered by then is abandoned, so a hung provider cannot stall the session. */
export const JUDGE_TIMEOUT_MS = 60_000;

/** Longest judge reason passed on to the agent and the notices. */
const REASON_LIMIT = 200;

/** The judge's reason on one line, without control characters, at most `REASON_LIMIT` long. */
export function clampReason(reason: string): string {
	const line = reason
		.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	// By code point, so an emoji or other astral character is never split.
	const chars = Array.from(line);
	return chars.length > REASON_LIMIT ? `${chars.slice(0, REASON_LIMIT - 1).join("")}…` : line;
}

const SUPERSEDED_PROMPT =
	"The goal continuation just above no longer applies: the user sent input or changed the goal since it was queued. Do not act on it. Reply with one short line.";

function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui?.notify(message, type);
	} catch {
		// best effort: a failed notice must never break the session
	}
}

/** The goal of this session: the snapshot `describeGoal` shows, plus the criteria the check judges. */
interface ActiveGoal extends GoalSnapshot {
	title: string;
	criteria: Criterion[];
	/** The last verdict the judge gave for each criterion. It is the previous verdict at the next check. */
	lastVerdicts: Map<string, CriterionVerdict>;
}

/** The verdict of a command criterion until command criteria run. */
export const COMMAND_NOT_RUN_REASON = "command criteria are not run yet";

/** The label of a verdict: `regression` for a pass that now fails, else the verdict value. */
function verdictLabel(verdict: CriterionVerdict): string {
	return verdict.regression ? "regression" : verdict.verdict;
}

/** One line for a criterion that did not pass: `c2 (fail): <reason>`. */
function verdictLine(verdict: CriterionVerdict): string {
	return `${verdict.id} (${verdictLabel(verdict)}): ${verdict.reason}`;
}

function continuePrompt(goal: ActiveGoal, notPassed: CriterionVerdict[]): string {
	const lines = notPassed.map((verdict) => {
		const criterion = goal.criteria.find((c) => c.id === verdict.id);
		return `- ${verdict.id} (${verdictLabel(verdict)}): ${criterion?.text ?? ""}\n  Reason: ${verdict.reason}`;
	});
	return `Goal check: the goal is not achieved yet.

Goal: ${goal.title}

Criteria that did not pass:
${lines.join("\n")}

The next check reads only the tool calls and results of your next run. Show tool evidence again for each criterion named here.
Keep working on these criteria. Finish with your answer when you believe they are met.`;
}

export default function (pi: ExtensionAPI): void {
	let goal: ActiveGoal | null = null;
	let check: { controller: AbortController } | undefined;
	// Bumped whenever a queued continuation stops applying: the goal is set,
	// cleared or achieved, the user starts a run, or a newer check begins. Pi
	// defers a continuation sent from agent_settled until input the user gave
	// meanwhile has run, so it can arrive stale.
	let generation = 0;
	// The goal each queued continuation was counted against, by its generation.
	// A continuation defused before it ran gives its count back.
	const queued = new Map<number, ActiveGoal>();
	// The leaf id when the current run started: the judge reads only the entries
	// after it. `null` means the branch was empty then. `undefined` means no start
	// is known, so the judge has no evidence. Cleared at each settled check.
	let runStart: string | null | undefined;

	const cancelCheck = () => {
		const active = check;
		check = undefined;
		active?.controller.abort();
	};

	/**
	 * Stop the loop until the user acts: only the user can change the open
	 * criteria. No continuation is sent and the budget is not used. This is
	 * the one place that stops a goal for the user.
	 */
	const stopForUser = (ctx: ExtensionContext, stopped: ActiveGoal, reason: string) => {
		stopped.status = "blocked";
		stopped.blockedReason = reason;
		notify(ctx, `Goal blocked, it needs the user: ${reason}`, "warning");
	};

	const reset = () => {
		goal = null;
		generation += 1;
		queued.clear();
		runStart = undefined;
		cancelCheck();
	};

	// Only input the user gave counts: another extension's sendUserMessage()
	// also starts a "user" run, and must not defuse a valid continuation.
	pi.on("input", async (event) => {
		if (event.source !== "extension") generation += 1;
		return { action: "continue" };
	});

	pi.on("before_agent_start", async (event, ctx) => {
		// Recorded for every run, also with no goal: `/goal` can be set while the run works.
		try {
			runStart = ctx.sessionManager.getLeafId();
		} catch {
			runStart = undefined;
		}
		if (event.messageType === "user") return;
		if (event.message.customType !== GOAL_CONTINUE_MESSAGE_TYPE) return;
		const details = event.message.details as { generation?: unknown } | undefined;
		const sentFor = typeof details?.generation === "number" ? queued.get(details.generation) : undefined;
		if (typeof details?.generation === "number") queued.delete(details.generation);
		if (details?.generation === generation) return;
		// It never pushed the agent on: give its count back to the goal it was
		// counted against, if that goal is still the current one.
		if (sentFor && sentFor === goal && sentFor.continuations > 0) {
			sentFor.continuations -= 1;
			if (sentFor.status === "exhausted") sentFor.status = "active";
		}
		return {
			message: {
				customType: GOAL_CONTINUE_MESSAGE_TYPE,
				content: SUPERSEDED_PROMPT,
				display: true,
				details: { superseded: true },
			},
		};
	});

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
				generation += 1;
				cancelCheck();
				notify(ctx, "Goal cleared");
				return;
			}
			if (command.kind === "error") {
				notify(ctx, command.message, "error");
				return;
			}
			const parsed = command.kind === "ticket" ? readTicketGoal(command.path, ctx.cwd) : command;
			if ("error" in parsed) {
				notify(ctx, parsed.error, "error");
				return;
			}
			const maxTurns = command.maxTurns ?? loadGoalConfig().maxTurns;
			cancelCheck();
			generation += 1;
			goal = {
				text: goalText(parsed),
				title: parsed.title,
				criteria: parsed.criteria,
				maxTurns,
				continuations: 0,
				status: "active",
				lastVerdicts: new Map(),
			};
			const label = maxTurns === 1 ? "continuation" : "continuations";
			notify(ctx, `Goal set (max ${maxTurns} ${label}): ${parsed.title}`);
		},
	});

	pi.on("agent_settled", async (event, ctx) => {
		// The run is over: its start id must not cover the next run too.
		const startLeafId = runStart;
		runStart = undefined;
		const current = goal;
		if (check || !current || current.status !== "active" || event.aborted) return;

		if (!lastAssistantText(ctx)) return;

		const sessionModel = ctx.model;
		if (!sessionModel) {
			notify(ctx, "Goal check skipped: no session model is selected.", "warning");
			return;
		}

		const controller = new AbortController();
		// Read fresh at each check: the user can fix the config after the notice.
		const judgment = current.criteria.filter((criterion) => criterion.kind === "judgment");
		const judgmentIds = judgment.map((criterion) => criterion.id);
		let judged: CriterionVerdict[] | undefined;
		let call: (() => ReturnType<typeof judgeGoal>) | undefined;
		if (judgment.length > 0) {
			const resolved = resolveJudgeModel(loadGoalConfig().judgeModel, ctx.modelRegistry, sessionModel);
			const entries = runEntries(readBranch(ctx), startLeafId);
			if (!resolved.ok) {
				// Only the user can fix the config, so the goal blocks. The agent never sees this reason.
				judged = allUnknown(judgmentIds, `the judge model is not available: ${resolved.message}`).map(
					(verdict): CriterionVerdict => ({ ...verdict, needsUser: true }),
				);
			} else if (!entries) {
				judged = allUnknown(
					judgmentIds,
					"the start of this run is not on the branch, so its evidence is not known",
				);
			} else {
				const completeSimple = resolveSideCall(ctx.modelRegistry);
				if (!completeSimple) {
					notify(ctx, "Goal check skipped: this Pi host has no model runtime.", "warning");
					return;
				}
				const evidence = buildEvidence(entries);
				call = () =>
					judgeGoal({
						completeSimple,
						model: resolved.model,
						sessionId: `${ctx.sessionManager.getSessionId()}-goal`,
						title: current.title,
						criteria: judgment,
						evidence,
						previous: [...current.lastVerdicts.values()],
						signal: controller.signal,
					});
			}
		}

		const mine = { controller };
		check = mine;
		generation += 1;
		// Told apart from a cancel, so the user sees a hung provider as one.
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, JUDGE_TIMEOUT_MS);
		try {
			if (call) {
				const result = await call();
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
					const message = timedOut ? `judge call timed out after ${JUDGE_TIMEOUT_MS / 1000}s` : result.message;
					notify(ctx, `Goal check failed: ${message}`, "warning");
					return;
				}
				// A fail from new evidence after a pass is a regression. Then the judge's
				// own verdicts replace the stored ones; a made-up unknown does not.
				judged = result.verdicts.map((verdict): CriterionVerdict => {
					const before = current.lastVerdicts.get(verdict.id);
					const regression = verdict.verdict === "fail" && before?.verdict === "pass" && !verdict.synthetic;
					return regression ? { ...verdict, regression: true } : verdict;
				});
				for (const verdict of judged) {
					if (verdict.synthetic) continue;
					const { id, verdict: value, reason } = verdict;
					current.lastVerdicts.set(id, { id, verdict: value, reason: clampReason(reason) });
				}
			}
			if (check !== mine || goal !== current) return;

			const verdicts = current.criteria.map((criterion): CriterionVerdict => {
				if (criterion.kind === "command") {
					return { id: criterion.id, verdict: "unknown", reason: COMMAND_NOT_RUN_REASON, needsUser: true };
				}
				return (
					judged?.find((verdict) => verdict.id === criterion.id) ?? {
						id: criterion.id,
						verdict: "unknown",
						reason: "the judge gave no verdict for it",
					}
				);
			});
			const notPassed = verdicts
				.filter((verdict) => verdict.verdict !== "pass")
				.map((verdict) => ({ ...verdict, reason: clampReason(verdict.reason) }));
			if (notPassed.length === 0) {
				goal = null;
				generation += 1;
				notify(ctx, `Goal achieved: ${current.title}`);
				return;
			}
			const summary = notPassed.map(verdictLine).join("; ");
			// The continuation names only what the agent can change.
			const fixable = notPassed.filter((verdict) => !verdict.needsUser);
			if (fixable.length === 0) {
				stopForUser(ctx, current, summary);
				return;
			}
			if (current.continuations >= current.maxTurns) {
				current.status = "exhausted";
				const label = current.maxTurns === 1 ? "continuation" : "continuations";
				notify(ctx, `Goal not met after ${current.maxTurns} ${label}: ${summary}`, "warning");
				return;
			}

			current.continuations += 1;
			queued.set(generation, current);
			notify(ctx, `Goal not met (${current.continuations}/${current.maxTurns}): ${summary}`);
			pi.sendMessage(
				{
					customType: GOAL_CONTINUE_MESSAGE_TYPE,
					content: continuePrompt(current, fixable),
					display: true,
					details: {
						goal: current.text,
						continuation: current.continuations,
						maxTurns: current.maxTurns,
						reason: summary,
						verdicts: fixable,
						generation,
					},
				},
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		} finally {
			clearTimeout(timer);
			if (check === mine) check = undefined;
		}
	});
}
