/**
 * check — the check after each settled run: the command criteria, the judge
 * call, the stop rules, and the continuation or the stop. `createGoalCheck`
 * keeps the running check private: the session runs it at `agent_settled`
 * and cancels it when the goal changes.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { createLocalBashOperations, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey } from "@earendil-works/pi-tui";
import { type DeskStore, type GoalPatch, type GoalVerdict, LIMITS } from "@hs1n/mono-desk-store";
import { costSince, recordSideCallUsage, resolveSideCall } from "@hs1n/mono-sidecall";
import { acceptedFor, type CommandCriterion, commandCriteria, runCommandCriteria, showCommand } from "./commands.js";
import { loadGoalConfig, loadGuardOptions } from "./config.js";
import type { Continuations } from "./continuation.js";
import { DECISION_CONTINUE, type DecisionDesk, type LimitStopInfo, stopVerdicts, waitingNote } from "./decision.js";
import {
	type ActiveGoal,
	clampReason,
	clip,
	errorText,
	hasDeskCommand,
	hasInteractiveUI,
	movedMessage,
	notify,
	type SaveResult,
	syncWorkstream,
	verdictLine,
	withStore,
} from "./goal.js";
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
import { evaluateStops, type LimitStop, limitReason } from "./limits.js";

/** A judge call that has not answered by then is abandoned, so a hung provider cannot stall the session. */
export const JUDGE_TIMEOUT_MS = 60_000;

/** The longest command text in the status line, so "Esc cancels" stays visible. */
const STATUS_COMMAND_LIMIT = 60;
const STATUS_KEY = "mono-goal";

/** Set or clear the status line of the command check. Only in the interactive UI, where Escape is heard. */
function commandStatus(ctx: ExtensionContext, criterion: CommandCriterion | undefined): void {
	if (!hasInteractiveUI(ctx) || typeof ctx.ui?.setStatus !== "function") return;
	try {
		if (!criterion) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		const chars = Array.from(showCommand(criterion.command));
		const command =
			chars.length > STATUS_COMMAND_LIMIT ? `${chars.slice(0, STATUS_COMMAND_LIMIT - 1).join("")}…` : chars.join("");
		ctx.ui.setStatus(STATUS_KEY, `goal: ${criterion.id} ${command} — Esc cancels`);
	} catch {
		// best effort: a status line must never break the check
	}
}

/** Pi's shell settings: `shellPath` (a leading `~` is the home folder) and `shellCommandPrefix`. */
function shellSettings(pi: ExtensionAPI): { shellPath?: string; commandPrefix?: string } {
	try {
		const settings = typeof pi.getSettings === "function" ? pi.getSettings() : undefined;
		let shellPath = typeof settings?.shellPath === "string" && settings.shellPath ? settings.shellPath : undefined;
		if (shellPath === "~") shellPath = homedir();
		else if (shellPath?.startsWith("~/")) shellPath = join(homedir(), shellPath.slice(2));
		const prefix = settings?.shellCommandPrefix;
		return { shellPath, commandPrefix: typeof prefix === "string" && prefix ? prefix : undefined };
	} catch {
		return {};
	}
}

/**
 * Listen for Escape in the terminal while command criteria run. Returns the
 * remover. Pi does not send Escape to an extension's child process.
 */
function listenForEscape(ctx: ExtensionContext, onEscape: () => void): () => void {
	if (!hasInteractiveUI(ctx) || typeof ctx.ui?.onTerminalInput !== "function") return () => {};
	try {
		return ctx.ui.onTerminalInput((data) => {
			if (!matchesKey(data, "escape")) return undefined;
			if (!isKeyRelease(data)) onEscape();
			return { consume: true };
		});
	} catch {
		return () => {};
	}
}

/** The stop info of `stops`, with the open verdicts that the decision context names. */
function limitInfo(stops: LimitStop[], open: CriterionVerdict[], extra = ""): LimitStopInfo {
	return { limits: stops.map((stop) => stop.name), head: `${limitReason(stops, "")}${extra}`, open };
}

/** The counters of a goal as a store patch, saved with every check. */
function countersPatch(goal: ActiveGoal): GoalPatch {
	return {
		continuations: goal.continuations,
		costUsed: goal.costUsed,
		costCheckedAt: goal.costCheckedAt,
		attempts: goal.attempts,
		staleRuns: goal.staleRuns,
		lastFailed: goal.failing ?? null,
	};
}

/** All session entries, of all branches, as Pi's footer reads them; none when the host fails. */
function allEntries(ctx: ExtensionContext): unknown[] {
	try {
		const entries = ctx.sessionManager.getEntries();
		return Array.isArray(entries) ? entries : [];
	} catch {
		return [];
	}
}

/** The owner guards of the session, shared with its other hooks. Each one gives its own notice. */
export interface CheckGuards {
	/** Save the goal and this check's verdicts in one write, only while this session owns the open goal. */
	saveChecked: (
		ctx: ExtensionContext,
		store: DeskStore | undefined,
		saved: ActiveGoal,
		patch: GoalPatch,
		verdicts?: GoalVerdict[],
	) => SaveResult;
	/** False when this session no longer owns the stored goal; a lost goal is dropped. */
	stillOwned: (ctx: ExtensionContext, store: DeskStore | undefined, owned: ActiveGoal) => boolean;
	/** The store of a stored goal, or undefined after the skip notice. */
	storeForCheck: (ctx: ExtensionContext) => Promise<DeskStore | undefined>;
	/** Drop a goal that another session took, with its notice. */
	drop: (ctx: ExtensionContext, lost: ActiveGoal, how: "moved") => void;
}

/** What the check needs from the session. */
export interface GoalCheckDeps {
	pi: ExtensionAPI;
	/** The goal of the session now. */
	current: () => ActiveGoal | null;
	/** The goal is achieved: the session holds no goal now. */
	end: () => void;
	guards: CheckGuards;
	continuations: Pick<Continuations<ActiveGoal>, "bump" | "send" | "waiting" | "withdraw">;
	desk: Pick<DecisionDesk, "open" | "close" | "watch">;
}

export interface GoalCheck {
	/**
	 * Check the current goal after a settled run that started at `startLeafId`.
	 * `compactionFailed`: an overflow compaction failed in this run, so the run ended with no answer.
	 */
	run(
		event: { aborted?: boolean },
		ctx: ExtensionContext,
		startLeafId: string | null | undefined,
		compactionFailed?: boolean,
	): Promise<void>;
	/** Stop the running check; its result is dropped. */
	cancel(): void;
}

export function createGoalCheck(deps: GoalCheckDeps): GoalCheck {
	const { pi, current: currentGoal, end, continuations, desk: decisions } = deps;
	const { saveChecked, stillOwned, storeForCheck, drop } = deps.guards;
	let check: { controller: AbortController } | undefined;

	const cancel = () => {
		const active = check;
		check = undefined;
		active?.controller.abort();
	};

	/**
	 * Stop the loop until the user acts: only the user can change the open
	 * criteria. No continuation is sent and the budget is not used. This is
	 * the one place that stops a goal for the user.
	 */
	const stopForUser = (
		ctx: ExtensionContext,
		store: DeskStore | undefined,
		stopped: ActiveGoal,
		reason: string,
		verdicts: GoalVerdict[] = [],
		limit?: LimitStopInfo,
	) => {
		const saved = saveChecked(
			ctx,
			store,
			stopped,
			{ ...countersPatch(stopped), status: "blocked", blockedReason: clip(reason, LIMITS.blockedReason) },
			verdicts,
		);
		if (saved === "lost") return;
		stopped.status = "blocked";
		stopped.blockedReason = reason;
		stopped.stopLimits = limit?.limits;
		if (saved === "saved" && stopped.id !== undefined)
			withStore(ctx, store, (desk) => syncWorkstream(desk, stopped.workstream, "blocked"));
		const opened = saved === "saved" && limit && store ? decisions.open(store, stopped, limit) : undefined;
		const waits =
			stopped.decisionId !== undefined
				? `${/[.!?]$/.test(reason) ? "" : "."} ${waitingNote(stopped.decisionId, stopped.workstream, hasDeskCommand(pi))}`
				: "";
		// A goal keeps the cost limit it was set with: a config change does not lift this stop.
		const costHint = limit?.limits.includes("cost")
			? ` ${stopped.decisionId !== undefined && hasDeskCommand(pi) ? `To go on, answer the decision with "${DECISION_CONTINUE}", or ` : "A resume keeps the cost used, so the goal stops again at its next check. To go on, "}set the goal again with --max-cost <usd>. Raise maxCostUsd in the mono-goal config for later goals.`
			: "";
		notify(ctx, `Goal blocked, it needs the user: ${reason}${waits}${costHint}`, "warning");
		if (opened === "lost") {
			drop(ctx, stopped, "moved");
			return;
		}
		if (opened !== undefined && opened !== "opened") {
			notify(ctx, `Goal stays blocked, mono-goal could not open a desk decision: ${opened.error}`, "warning");
		}
		// A decision kept from an earlier stop is polled again, also after a block for the user.
		decisions.watch(ctx);
	};

	const run = async (
		event: { aborted?: boolean },
		ctx: ExtensionContext,
		startLeafId: string | null | undefined,
		compactionFailed = false,
	): Promise<void> => {
		const current = currentGoal();
		if (check || !current || current.status !== "active") return;
		// The user stopped the run: no check, and a continuation that waits for its turn does not start one.
		if (event.aborted) {
			continuations.withdraw(current);
			return;
		}
		// Synchronous, before any await: the turn scheduler chooses the next turn soon after the run settles.
		const waiting = continuations.waiting();
		// Another turn went first. The continuation still applies and its own run is checked: a check now
		// would make it stale, and a slow judge would let a later source go before it.
		if (waiting === "current") return;
		// Input of the user made it stale before it ran: it gives its count back, and this check sends a new one.
		if (waiting === "stale") continuations.withdraw(current);

		const commands = commandCriteria(current.criteria);
		const controller = new AbortController();
		const judgment = current.criteria.filter((criterion) => criterion.kind === "judgment");
		const judgmentIds = judgment.map((criterion) => criterion.id);
		let judged: CriterionVerdict[] | undefined;
		let call: (() => ReturnType<typeof judgeGoal>) | undefined;
		// Set when the judge cannot run this time: the notice, or "" for a silent skip.
		// It skips only the judge; command criteria still run.
		let skip: string | undefined;
		if (judgment.length > 0) {
			const sessionModel = ctx.model;
			if (!lastAssistantText(ctx) && compactionFailed) {
				// Not a silent skip: the run failed, so it counts toward the limits like any other check.
				judged = allUnknown(
					judgmentIds,
					"the context overflowed and the compaction failed, so the run ended with no answer",
				);
			} else if (!lastAssistantText(ctx)) {
				skip = "";
			} else if (!sessionModel) {
				skip = "Goal check skipped: no session model is selected.";
			} else {
				// The model taken when the goal was set: a config change during the goal has no effect on it.
				const resolved = resolveJudgeModel(current.judgeModel, ctx.modelRegistry, sessionModel);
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
						skip = "Goal check skipped: this Pi host has no model runtime.";
					} else {
						const evidence = buildEvidence(entries);
						call = () =>
							judgeGoal({
								completeSimple,
								model: resolved.model,
								sessionId: `${ctx.sessionManager.getSessionId()}-goal`,
								title: current.title,
								criteria: judgment,
								evidence,
								previous: [...current.lastVerdicts.values()].filter((v) => judgmentIds.includes(v.id)),
								signal: controller.signal,
							});
					}
				}
			}
		}
		if (skip !== undefined && commands.length === 0) {
			if (skip) notify(ctx, skip, "warning");
			return;
		}

		const mine = { controller };
		check = mine;
		continuations.bump();
		// Told apart from a cancel, so the user sees a hung provider as one.
		let timedOut = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		// Escape while the commands run: the check stops and records nothing.
		let escaped = false;
		let stopListening = () => {};
		// The goal's state and this check's verdicts, as the judge and the commands gave them, are saved below.
		const record: GoalVerdict[] = [];
		try {
			const store = current.id !== undefined ? await storeForCheck(ctx) : undefined;
			if (current.id !== undefined && !store) return;
			if (check !== mine || currentGoal() !== current) return;
			// Only the session that owns the goal checks it and sends continuations.
			if (!stillOwned(ctx, store, current)) return;

			// Commands run first, with their own time limit, before the judge and its early returns.
			let ran: CriterionVerdict[] = [];
			if (commands.length > 0) {
				stopListening = listenForEscape(ctx, () => {
					escaped = true;
					controller.abort();
				});
				const shell = shellSettings(pi);
				const result = await runCommandCriteria({
					criteria: current.criteria,
					// Commands accepted for another folder do not run here.
					accepted: acceptedFor(current.acceptedCommands, ctx.cwd),
					cwd: ctx.cwd,
					timeoutSec: loadGoalConfig().commandTimeoutSec,
					guard: loadGuardOptions(),
					exec: createLocalBashOperations(shell.shellPath ? { shellPath: shell.shellPath } : undefined).exec,
					signal: controller.signal,
					commandPrefix: shell.commandPrefix,
					onStart: (criterion) => commandStatus(ctx, criterion),
				});
				stopListening();
				commandStatus(ctx, undefined);
				if (result.cancelled) {
					if (escaped && check === mine && currentGoal() === current) notify(ctx, "Goal check cancelled");
					return;
				}
				if (check !== mine || currentGoal() !== current) return;
				if (!stillOwned(ctx, store, current)) return;
				ran = result.verdicts;
			}

			let judgeFailure: string | undefined;
			let fromJudge: CriterionVerdict[] = [];
			if (call) {
				timer = setTimeout(() => {
					timedOut = true;
					controller.abort();
				}, JUDGE_TIMEOUT_MS);
				const result = await call();
				clearTimeout(timer);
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
				if (check !== mine || currentGoal() !== current) return;
				if (!stillOwned(ctx, store, current)) return;
				if (result.ok) {
					judged = result.verdicts;
					fromJudge = result.verdicts;
				} else {
					judgeFailure = timedOut ? `judge call timed out after ${JUDGE_TIMEOUT_MS / 1000}s` : result.message;
				}
			}
			if (check !== mine || currentGoal() !== current) return;

			// The cost of the entries since the last check, also of this check's judge
			// call. Saved with every write of this check below.
			const spent = costSince(allEntries(ctx), current.costCheckedAt);
			current.costUsed += spent.cost;
			if (spent.newest) current.costCheckedAt = spent.newest;
			// A fail from new evidence after a pass is a regression, also with an
			// `unknown` between them. Then the new verdicts replace the stored ones;
			// a made-up verdict does not.
			const withRegression = (verdict: CriterionVerdict): CriterionVerdict => {
				const regression =
					verdict.verdict === "fail" && current.decided.get(verdict.id) === "pass" && !verdict.synthetic;
				return regression ? { ...verdict, regression: true } : verdict;
			};
			ran = ran.map(withRegression);
			if (fromJudge.length > 0) judged = fromJudge.map(withRegression);
			const fresh = [...ran, ...(fromJudge.length > 0 ? (judged ?? []) : [])].filter((v) => !v.synthetic);
			for (const criterion of current.criteria) {
				const verdict = fresh.find((v) => v.id === criterion.id);
				if (!verdict) continue;
				const { id, verdict: value, reason } = verdict;
				current.lastVerdicts.set(id, { id, verdict: value, reason: clampReason(reason) });
				if (value === "pass" || value === "fail") current.decided.set(id, value);
				// The same verdicts as the carry-over, so a reloaded goal compares with them.
				record.push({
					criterionId: id,
					verdict: value,
					reason: clampReason(reason),
					...(verdict.regression ? { regression: true } : {}),
				});
			}

			if (judgeFailure !== undefined) {
				// A command regression is reported here too: the carry-over already holds the fail.
				const regressions = ran
					.filter((verdict) => verdict.regression)
					.map((verdict) => verdictLine({ ...verdict, reason: clampReason(verdict.reason) }));
				// The next check compares with the fail, so a regression must stop here or never.
				const { stops } = evaluateStops(current, ran, { judge: "failed" });
				if (stops.length > 0) {
					const open = `judge call failed: ${judgeFailure}${regressions.length > 0 ? `; ${regressions.join("; ")}` : ""}`;
					stopForUser(
						ctx,
						store,
						current,
						limitReason(stops, open),
						record,
						limitInfo(stops, stopVerdicts(current, ran), `; judge call failed: ${clampReason(judgeFailure)}`),
					);
					return;
				}
				if (saveChecked(ctx, store, current, countersPatch(current), record) === "lost") return;
				const regressed = regressions.length > 0 ? `. Commands: ${regressions.join("; ")}` : "";
				notify(ctx, `Goal check failed: ${judgeFailure}${regressed}`, "warning");
				return;
			}

			// With the judge skipped, its criteria have no verdict this time and are left out.
			const verdicts = current.criteria.flatMap((criterion): CriterionVerdict[] => {
				if (criterion.kind === "command") {
					// Fail closed: a command criterion with no verdict never counts as a pass.
					return [
						ran.find((v) => v.id === criterion.id) ?? {
							id: criterion.id,
							verdict: "unknown",
							reason: "the command did not run",
							needsUser: true,
							synthetic: true,
						},
					];
				}
				if (skip !== undefined) return [];
				return [
					judged?.find((verdict) => verdict.id === criterion.id) ?? {
						id: criterion.id,
						verdict: "unknown",
						reason: "the judge gave no verdict for it",
					},
				];
			});
			const notPassed = verdicts
				.filter((verdict) => verdict.verdict !== "pass")
				.map((verdict) => ({ ...verdict, reason: clampReason(verdict.reason) }));
			// The continuation names only what the agent can change.
			const fixable = notPassed.filter((verdict) => !verdict.needsUser);
			if (skip !== undefined && fixable.length === 0) {
				// The judge did not run, so the goal can be neither achieved nor blocked now; only the cost can stop it.
				const { stops, counters } = evaluateStops(current, verdicts, { judge: "skipped" });
				current.latestFixable = counters.latestFixable;
				if (stops.length > 0) {
					stopForUser(
						ctx,
						store,
						current,
						limitReason(stops, notPassed.map(verdictLine).join("; ")),
						record,
						limitInfo(stops, stopVerdicts(current, verdicts)),
					);
					return;
				}
				if (saveChecked(ctx, store, current, countersPatch(current), record) === "lost") return;
				if (skip) notify(ctx, skip, "warning");
				return;
			}
			if (notPassed.length === 0 && current.criteria.length > 0) {
				end();
				// The status is its own write, so a verdict that fails to save cannot keep the stored goal open.
				let ended: SaveResult = "saved";
				if (current.id !== undefined && store) {
					try {
						ended = store.saveCheck(current.id, current.ownerSession ?? "", [], {
							...countersPatch(current),
							status: "achieved",
						})
							? "saved"
							: "lost";
					} catch (error) {
						notify(
							ctx,
							`Goal achieved: ${current.title}. The goal store failed, the stored goal is still open: ${errorText(error)}`,
							"warning",
						);
						return;
					}
				}
				if (ended === "lost") {
					notify(ctx, movedMessage(current.workstream), "warning");
					return;
				}
				if (current.id !== undefined && store) {
					const goalId = current.id;
					if (record.length > 0) withStore(ctx, store, (desk) => desk.recordVerdicts(goalId, record));
					withStore(ctx, store, (desk) => syncWorkstream(desk, current.workstream, "done"));
					decisions.close(ctx, store, current.decisionId);
				}
				notify(ctx, `Goal achieved: ${current.title}`);
				return;
			}
			const summary = notPassed.map(verdictLine).join("; ");
			const { stops, counters } = evaluateStops(current, verdicts, {
				judge: skip === undefined ? "ran" : "skipped",
			});
			current.staleRuns = counters.staleRuns;
			current.failing = counters.failing;
			current.latestFixable = counters.latestFixable;
			if (fixable.length === 0) {
				// Nothing the agent can fix failed: the next full check is a new base for no progress.
				stopForUser(ctx, store, current, summary, record);
				return;
			}
			if (skip) notify(ctx, skip, "warning");
			const fixableIds = fixable.map((verdict) => verdict.id);
			if (stops.length > 0) {
				stopForUser(ctx, store, current, limitReason(stops, summary), record, limitInfo(stops, notPassed));
				return;
			}

			// Saved before the send, so a reload never gives back a continuation already sent.
			// A goal this session cannot save sends nothing: it may belong to another session now.
			const attempts = { ...current.attempts };
			for (const id of fixableIds) attempts[id] = Math.min((attempts[id] ?? 0) + 1, LIMITS.maxAttempts);
			const saved = saveChecked(
				ctx,
				store,
				current,
				{ ...countersPatch(current), continuations: current.continuations + 1, attempts },
				record,
			);
			if (saved !== "saved") return;
			current.continuations += 1;
			current.attempts = attempts;
			notify(ctx, `Goal not met (${current.continuations}/${current.maxTurns}): ${summary}`);
			continuations.send(ctx, current, fixable, summary);
		} finally {
			clearTimeout(timer);
			stopListening();
			if (commands.length > 0) commandStatus(ctx, undefined);
			if (check === mine) check = undefined;
		}
	};

	return { run, cancel };
}
