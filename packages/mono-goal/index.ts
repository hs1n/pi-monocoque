/**
 * mono-goal — Pi extension. `/goal` sets a goal: a title and criteria. After
 * each settled agent run (`agent_settled`) a side call to the judge model
 * gives one verdict per judgment criterion, from the evidence of that run.
 * The goal is achieved only when every criterion passes. Otherwise, while the
 * continuation budget is not spent, the extension sends a follow-up that
 * names each criterion that the agent can fix. Autonomy limits stop the loop:
 * a regression, the cost, the attempts per criterion, no progress and the
 * total continuations (`maxTurns`, default 3). A stop, and a check where only
 * the user can change what is still open, blocks the goal: no follow-up is
 * sent and the budget is not used.
 *
 * A command criterion runs its shell command after each settled run, in the
 * project directory, with the bash guard rules. Exit code 0 is a pass. The
 * user accepts each command text before it runs the first time.
 *
 * The goal is stored in the desk file (`@hs1n/mono-desk-store`) under a desk
 * workstream. The session that owns it reloads it at `session_start`; another
 * session takes it with `/goal resume <workstream>`. A limit stop opens one desk
 * decision; the owner session polls it and acts on the user's answer.
 */

import type { BeforeAgentStartEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	type AcceptedCommands,
	DeskError,
	type DeskStore,
	type Goal,
	GoalOwnedError,
	type GoalPatch,
	type GoalVerdict,
	LIMITS,
} from "@hs1n/mono-desk-store";
import { KEEP_DUE, stateNote } from "@hs1n/mono-turn-kit";
import { createGoalCheck } from "./check.js";
import { defaultWorkstream, describeGoal, formatUsd, parseGoalCommand } from "./command.js";
import { acceptedFor, realFolder, showCommand, unacceptedCommands } from "./commands.js";
import { DEFAULT_MAX_COST_USD, loadGoalConfig } from "./config.js";
import { createContinuations, GOAL_CONTINUE_MESSAGE_TYPE, supersededMessage } from "./continuation.js";
import { type Criterion, goalText, readTicketGoal } from "./criteria.js";
import { createDecisionDesk } from "./decision.js";
import {
	type ActiveGoal,
	clip,
	endedMessage,
	errorText,
	hasDeskCommand,
	hasInteractiveUI,
	movedMessage,
	notify,
	type SaveResult,
	syncWorkstream,
	withStore,
} from "./goal.js";
import type { CriterionVerdict } from "./judge.js";
import { canRevive } from "./limits.js";
import { formatGoalReminder } from "./reminder.js";
import { closeGoalStore, goalStore, onGoalStoreReset } from "./store.js";

export { JUDGE_TIMEOUT_MS } from "./check.js";
export { GOAL_CONTINUE_MESSAGE_TYPE } from "./continuation.js";
export {
	DECISION_CHANGE,
	DECISION_CONTINUE,
	DECISION_POLL_MS,
	DECISION_STOP,
	decisionContext,
	GOAL_DECISION_MESSAGE_TYPE,
} from "./decision.js";
export { clampReason } from "./goal.js";

export const GOAL_COMMAND = "goal";

export const ACCEPT_COMMANDS = "Run these commands";
export const DECLINE_COMMANDS = "Do not run them";

/**
 * Ask the user to accept each command criterion whose exact text is not
 * accepted yet for this folder. Commands accepted for another folder do not
 * count. Returns the accepted commands with the new ones, for the real path
 * of `ctx.cwd`, or undefined when nothing new is accepted. Without an
 * interactive UI nothing is asked: those criteria stay `unknown` and the goal
 * blocks at its next check.
 */
async function askAcceptance(
	ctx: ExtensionContext,
	criteria: readonly Criterion[],
	stored: AcceptedCommands | undefined,
): Promise<AcceptedCommands | undefined> {
	const accepted = acceptedFor(stored, ctx.cwd);
	const open = unacceptedCommands(criteria, accepted);
	if (open.length === 0) return undefined;
	const ids = open.map((criterion) => criterion.id).join(", ");
	if (!hasInteractiveUI(ctx) || typeof ctx.ui?.select !== "function") {
		notify(ctx, `Goal commands are not accepted, so they do not run (no interactive UI): ${ids}`, "warning");
		return undefined;
	}
	const list = open.map((criterion) => `- ${criterion.id}: ${showCommand(criterion.command)}`).join("\n");
	let answer: string | undefined;
	try {
		answer = await ctx.ui.select(
			`Goal commands\nmono-goal runs these commands in ${showCommand(ctx.cwd)} after each settled run, with the bash guard rules:\n${list}`,
			[ACCEPT_COMMANDS, DECLINE_COMMANDS],
			{ blockedKind: "permission" },
		);
	} catch {
		answer = undefined;
	}
	if (answer !== ACCEPT_COMMANDS) {
		notify(ctx, `Goal commands not accepted, they stay unknown: ${ids}`, "warning");
		return undefined;
	}
	const commands = { ...accepted };
	for (const criterion of open) commands[criterion.id] = criterion.command;
	return { cwd: realFolder(ctx.cwd), commands };
}

/** The statuses of a goal that the session that owns it loads again. */
const LOADED_STATUSES = ["active", "blocked"] as const;

/** The session id, or undefined when the host gives none. */
function sessionIdOf(ctx: ExtensionContext): string | undefined {
	try {
		return ctx.sessionManager.getSessionId() || undefined;
	} catch {
		return undefined;
	}
}

/** The judge model of the config, cut to the store limit; undefined when none is set. */
function configJudgeModel(): string | undefined {
	const key = loadGoalConfig().judgeModel;
	return key === undefined ? undefined : clip(key, LIMITS.judgeModel);
}

/**
 * An in-memory goal from its stored row and the latest verdict of each criterion.
 * Undefined when the stored criteria are not readable: such a goal could never be judged.
 */
function fromStored(
	row: Goal,
	verdicts: ReturnType<DeskStore["lastVerdicts"]>,
	history: ReturnType<DeskStore["listVerdicts"]>,
): ActiveGoal | undefined {
	if (row.criteria.length === 0) return undefined;
	const criteria: Criterion[] = row.criteria.map((criterion) => ({ ...criterion }));
	const ids = new Set(criteria.map((c) => c.id));
	const lastVerdicts = new Map<string, CriterionVerdict>();
	for (const verdict of verdicts) {
		if (!ids.has(verdict.criterionId)) continue;
		lastVerdicts.set(verdict.criterionId, {
			id: verdict.criterionId,
			verdict: verdict.verdict,
			reason: verdict.reason,
		});
	}
	// Oldest check first: the last pass or fail of each criterion wins.
	const decided = new Map<string, "pass" | "fail">();
	for (const verdict of history) {
		if (!ids.has(verdict.criterionId)) continue;
		if (verdict.verdict === "pass" || verdict.verdict === "fail") decided.set(verdict.criterionId, verdict.verdict);
	}
	const goal: ActiveGoal = {
		text: goalText({ title: row.title, criteria }),
		title: row.title,
		criteria,
		maxTurns: row.maxTurns,
		continuations: row.continuations,
		status: row.status === "blocked" ? "blocked" : "active",
		lastVerdicts,
		decided,
		acceptedCommands: row.acceptedCommands,
		workstream: row.workstream,
		ownerSession: row.ownerSession,
		id: row.id,
		costUsed: row.costUsed,
		costCheckedAt: row.costCheckedAt ?? row.createdAt,
		maxAttempts: row.maxAttempts,
		maxStaleRuns: row.maxStaleRuns,
		attempts: { ...row.attempts },
		staleRuns: row.staleRuns,
		stopOnRegression: row.stopOnRegression,
	};
	if (row.maxCostUsd !== undefined) goal.maxCostUsd = row.maxCostUsd;
	if (row.judgeModel !== undefined) goal.judgeModel = row.judgeModel;
	if (row.lastFailed) goal.failing = [...row.lastFailed];
	if (row.blockedReason) goal.blockedReason = row.blockedReason;
	if (row.decisionId !== undefined) goal.decisionId = row.decisionId;
	return goal;
}

export default function (pi: ExtensionAPI): void {
	let goal: ActiveGoal | null = null;
	// Bumped whenever a queued continuation stops applying: the goal is set,
	// cleared or achieved, the user starts a run, or a newer check begins.
	const continuations = createContinuations<ActiveGoal>(pi);
	// The leaf id when the current run started: the judge reads only the entries
	// after it. `null` means the branch was empty then. `undefined` means no start
	// is known, so the judge has no evidence. Cleared at each settled check.
	let runStart: string | null | undefined;

	// Bumped by each reset, so a goal loaded at session_start for an earlier session is dropped.
	let epoch = 0;
	// Set by a compaction or a tree jump while a goal is held: the next run gets the goal reminder once.
	let reminderDue = false;
	// Set when an overflow compaction of the current run failed: that run ended with no answer.
	let compactionFailed = false;

	/** The store, or undefined after a notice that starts with `failed`. */
	const openStore = async (ctx: ExtensionContext, failed = "Goal store failed"): Promise<DeskStore | undefined> => {
		try {
			return await goalStore();
		} catch (error) {
			storeFailed(ctx, error, failed);
			return undefined;
		}
	};

	const storeFailed = (ctx: ExtensionContext, error: unknown, failed = "Goal store failed") => {
		notify(ctx, `${failed}: ${errorText(error)}`, "warning");
	};

	/** The notice for a goal that another session took, or that ended there. */
	const dropLost = (ctx: ExtensionContext, lost: ActiveGoal, message: string) => {
		if (goal === lost) {
			goal = null;
			continuations.bump();
			continuations.cancel();
		}
		notify(ctx, message, "warning");
	};

	/**
	 * Save the goal's state and the verdicts of this check in one store
	 * transaction, only while this session owns the open goal. A goal that is
	 * lost is dropped with a notice. A store error is a notice; the caller sends
	 * no continuation then.
	 */
	const saveChecked = (
		ctx: ExtensionContext,
		store: DeskStore | undefined,
		saved: ActiveGoal,
		patch: GoalPatch,
		verdicts: GoalVerdict[] = [],
	): SaveResult => {
		const id = saved.id;
		if (id === undefined || !store) return "saved";
		try {
			if (store.saveCheck(id, saved.ownerSession ?? "", verdicts, patch)) return "saved";
		} catch (error) {
			notify(ctx, `Goal check not saved, the goal store failed: ${errorText(error)}`, "warning");
			return "failed";
		}
		dropLost(ctx, saved, movedMessage(saved.workstream));
		return "lost";
	};

	/** The notice for a check that cannot confirm the owner: nothing is saved and no continuation is sent. */
	const checkSkipped = (ctx: ExtensionContext, error: unknown) => {
		notify(
			ctx,
			`Goal check skipped, the goal store could not be read: ${errorText(error)}. No continuation is sent.`,
			"warning",
		);
	};

	/** The store of a stored goal, or undefined after the skip notice. */
	const storeForCheck = async (ctx: ExtensionContext): Promise<DeskStore | undefined> => {
		try {
			return await goalStore();
		} catch (error) {
			checkSkipped(ctx, error);
			return undefined;
		}
	};

	/**
	 * Check that this session still owns the stored goal. When another session
	 * took it, or it was cleared or achieved there, this session drops it. A read
	 * error fails closed: the goal stays in memory, but this check stops.
	 */
	const stillOwned = (ctx: ExtensionContext, store: DeskStore | undefined, owned: ActiveGoal): boolean => {
		if (owned.id === undefined) return true;
		// The caller gave the notice when the store did not open.
		if (!store) return false;
		let row: Goal | undefined;
		try {
			row = store.getGoal(owned.id);
		} catch (error) {
			if (!(error instanceof DeskError && error.message.endsWith("not found"))) {
				checkSkipped(ctx, error);
				return false;
			}
		}
		if (row && row.ownerSession !== owned.ownerSession) {
			dropLost(ctx, owned, movedMessage(owned.workstream));
			return false;
		}
		if (!row || row.status === "achieved" || row.status === "cleared") {
			dropLost(ctx, owned, endedMessage(owned.workstream));
			return false;
		}
		return true;
	};

	/**
	 * Make a goal active again: a revive, a resume or a new budget. The save
	 * comes first, with `patch`, the status `active`, no blocked reason and no
	 * decision. Only a saved goal changes in memory; then its workstream becomes
	 * `active` (when the goal was blocked, or `sync` asks) and the decision it
	 * held is closed. When the save fails, memory stays as it was, and
	 * `failed(reason)` is the notice (none when it gives undefined).
	 */
	const activate = (
		ctx: ExtensionContext,
		store: DeskStore | undefined,
		target: ActiveGoal,
		patch: GoalPatch,
		options: { failed: (reason: string) => string | undefined; sync?: boolean },
	): SaveResult => {
		const held = target.decisionId;
		const full: GoalPatch = { ...patch, status: "active", blockedReason: null };
		if (held !== undefined) full.decisionId = null;
		const fail = (reason: string): SaveResult => {
			const message = options.failed(reason);
			if (message !== undefined) notify(ctx, message, "warning");
			return "failed";
		};
		// Only a goal the store never saved changes without a save.
		if (target.id !== undefined) {
			if (!store) return fail("the goal store did not open");
			try {
				if (!store.saveCheck(target.id, target.ownerSession ?? "", [], full)) {
					dropLost(ctx, target, movedMessage(target.workstream));
					return "lost";
				}
			} catch (error) {
				return fail(errorText(error));
			}
		}
		const wasBlocked = target.status === "blocked";
		target.status = "active";
		delete target.blockedReason;
		delete target.decisionId;
		target.stopLimits = undefined;
		if (target.id !== undefined && store) {
			if (wasBlocked || options.sync)
				withStore(ctx, store, (desk) => syncWorkstream(desk, target.workstream, "active"));
			// The goal waits on no decision now: a later stop opens a fresh one.
			decisions.close(ctx, store, held);
		}
		return "saved";
	};

	const decisions = createDecisionDesk({
		pi,
		current: () => goal,
		drop: (ctx, lost, how) =>
			dropLost(ctx, lost, how === "moved" ? movedMessage(lost.workstream) : endedMessage(lost.workstream)),
		onStop: () => {
			goal = null;
			continuations.bump();
			continuations.cancel();
		},
		activate,
		continuations,
		store: goalStore,
		onStoreReset: onGoalStoreReset,
	});

	const check = createGoalCheck({
		pi,
		current: () => goal,
		end: () => {
			goal = null;
			continuations.bump();
			continuations.cancel();
		},
		guards: {
			saveChecked,
			stillOwned,
			storeForCheck,
			drop: (ctx, lost) => dropLost(ctx, lost, movedMessage(lost.workstream)),
		},
		continuations,
		desk: decisions,
	});

	/**
	 * Clear a stored goal of this session: one it replaces or one `/goal off`
	 * ends. A goal that another session took, or that is closed or gone, is not
	 * this session's to clear. A store error is a notice that the stored goal is still open.
	 */
	const clearStored = (
		ctx: ExtensionContext,
		store: DeskStore | undefined,
		stored: Pick<ActiveGoal, "id" | "ownerSession" | "workstream" | "decisionId">,
	): SaveResult => {
		const id = stored.id;
		if (id === undefined || !store) return "lost";
		try {
			if (!store.saveCheck(id, stored.ownerSession ?? "", [], { status: "cleared" })) return "lost";
			// A cleared goal waits on no decision: its desk decision is withdrawn.
			decisions.close(ctx, store, stored.decisionId);
			return "saved";
		} catch (error) {
			notify(
				ctx,
				`Goal store failed, the stored goal of workstream ${stored.workstream} is still open: ${errorText(error)}`,
				"warning",
			);
			return "failed";
		}
	};

	/** The notice for a `/goal` that the store refused; the current goal stays as it was. */
	const notSet = (ctx: ExtensionContext, error: unknown, workstream: string) => {
		const unchanged = goal ? " The current goal is unchanged." : "";
		if (error instanceof GoalOwnedError) {
			const how =
				error.status === "exhausted"
					? "Its goal is exhausted and cannot be resumed; name another workstream with --workstream."
					: `Run /goal resume ${workstream} to take it, or name another workstream with --workstream.`;
			notify(
				ctx,
				`Goal not set: workstream ${workstream} has an open goal of another session. ${how}${unchanged}`,
				"error",
			);
			return;
		}
		notify(ctx, `Goal not set, the goal store refused it: ${errorText(error)}.${unchanged}`, "error");
	};

	/** Memory only: the stored goal keeps its status, so the session that owns it loads it again. */
	const reset = () => {
		goal = null;
		continuations.reset();
		epoch += 1;
		runStart = undefined;
		reminderDue = false;
		compactionFailed = false;
		check.cancel();
		decisions.stop();
	};

	/**
	 * The goal section of the state note (@hs1n/mono-turn-kit) for a run after a
	 * compaction or a tree jump, once. An active goal gets it; a stopped goal only
	 * while its desk decision is open. A store that cannot be read keeps it due for
	 * the next run. A superseded continuation keeps it due too: that run gets its own message.
	 */
	const goalReminder = async (event: BeforeAgentStartEvent) => {
		if (!reminderDue) return undefined;
		if (
			event.messageType === "custom" &&
			event.message.customType === GOAL_CONTINUE_MESSAGE_TYPE &&
			!continuations.isCurrent(event.message.details)
		) {
			return KEEP_DUE;
		}
		const held = goal;
		if (!held) {
			reminderDue = false;
			return undefined;
		}
		let decisionId: number | undefined;
		if (held.status === "blocked") {
			const id = held.decisionId;
			let open = false;
			if (id !== undefined) {
				try {
					open = (await goalStore()).getDecision(id).status === "open";
				} catch {
					return KEEP_DUE;
				}
				// Read after the await: the goal may have changed meanwhile.
				if (goal !== held) return KEEP_DUE;
			}
			if (!open) {
				reminderDue = false;
				return undefined;
			}
			decisionId = id;
		}
		reminderDue = false;
		return formatGoalReminder(held, decisionId);
	};
	// Before this extension's own before_agent_start handler, so the note reads the run as it came.
	const note = stateNote(pi);
	note.provide("goal", (_ctx, event) => goalReminder(event));

	// Only input the user gave counts: another extension's sendUserMessage()
	// also starts a "user" run, and must not defuse a valid continuation.
	pi.on("input", async (event) => {
		if (event.source !== "extension") continuations.bump();
		return { action: "continue" };
	});

	pi.on("before_agent_start", async (event, ctx) => {
		// A continuation that waits now is not the one of this run: the check at its end leaves it waiting.
		continuations.runStarts();
		// Recorded for every run, also with no goal: `/goal` can be set while the run works.
		try {
			runStart = ctx.sessionManager.getLeafId();
		} catch {
			runStart = undefined;
		}
		// A failure before this run, such as a manual /compact, is not this run's.
		compactionFailed = false;
		if (event.messageType === "user" || event.message.customType !== GOAL_CONTINUE_MESSAGE_TYPE) {
			return undefined;
		}
		const taken = continuations.take(event.message.details, goal);
		if (taken === "current") return undefined;
		// It never pushed the agent on: its count and its attempts went back to the goal it was counted against.
		const sentFor = taken.refunded;
		if (sentFor) {
			// A stop by the attempts or the continuation limit alone ends when the
			// give-back lifts it. Any other stop, and a block for the user, stays.
			const store = sentFor.id !== undefined ? await storeForCheck(ctx) : undefined;
			// Read after the await: a poll tick may have acted on the goal meanwhile.
			let revived = goal === sentFor && canRevive(sentFor);
			const held = sentFor.decisionId;
			// The user already answered the stop's decision: that answer acts, through the poll, and
			// the goal is not revived. A read error fails closed.
			if (revived && held !== undefined && store) {
				try {
					revived = store.getDecision(held).status === "open";
				} catch {
					revived = false;
				}
			}
			const counts: GoalPatch = { continuations: sentFor.continuations, attempts: sentFor.attempts };
			const revive = (desk: DeskStore | undefined) =>
				activate(ctx, desk, sentFor, counts, {
					failed: (reason) => `Goal stays blocked, the goal store could not make it active again: ${reason}`,
				});
			if (sentFor.id === undefined) {
				if (revived) revive(undefined);
			} else if (store && goal === sentFor && stillOwned(ctx, store, sentFor)) {
				if (revived) revive(store);
				else saveChecked(ctx, store, sentFor, counts);
			}
		}
		// A superseded continuation gets its own message; the goal section of the state note stays due for the next run.
		return {
			message: supersededMessage(),
		};
	});

	pi.on("session_compact", async () => {
		if (goal) reminderDue = true;
	});
	pi.on("session_tree", async () => {
		if (goal) reminderDue = true;
	});
	// An overflow compaction that failed ends the run with no answer: the check counts that run.
	pi.on("session_compact_failed", async (event) => {
		if (event.reason === "overflow" && !event.aborted) compactionFailed = true;
	});

	// The goals this session owns come back; the next settled run checks them, nothing starts now.
	pi.on("session_start", async (_event, ctx) => {
		note.start(ctx);
		reset();
		const started = epoch;
		const owner = sessionIdOf(ctx);
		if (!owner) return;
		const store = await openStore(ctx);
		if (!store) return;
		let loaded: ActiveGoal | undefined;
		let others: string[] = [];
		withStore(ctx, store, (desk) => {
			// Newest first: a session holds one goal in memory.
			const [row, ...rest] = desk.listGoalsByOwner(owner, [...LOADED_STATUSES]);
			if (!row) return;
			others = rest.map((other) => other.workstream);
			loaded = fromStored(row, desk.lastVerdicts(row.id), desk.listVerdicts(row.id));
			if (!loaded) {
				notify(
					ctx,
					`Goal not loaded (workstream ${row.workstream}): its stored criteria are not readable.`,
					"warning",
				);
				return;
			}
			// A goal with no judge model taken (none was set, or a row from before) takes it from the config once, now.
			const judgeModel = loaded.judgeModel === undefined ? configJudgeModel() : undefined;
			if (judgeModel !== undefined) {
				loaded.judgeModel = judgeModel;
				desk.saveCheck(row.id, owner, [], { judgeModel });
			}
		});
		// A goal the user set meanwhile, or a later reset, wins.
		if (epoch !== started || goal) return;
		if (loaded) {
			goal = loaded;
			notify(ctx, `Goal restored: ${describeGoal(loaded, hasDeskCommand(pi))}`);
			// Its first tick acts on an answer given while the session did not run: no message is sent inside session_start.
			decisions.watch(ctx);
		}
		if (others.length > 0) {
			const clears = loaded ? "; that clears the loaded goal" : "";
			notify(
				ctx,
				`This session also owns open goals that are not loaded, on workstreams: ${others.join(", ")}. Run /goal resume <workstream> to work on one of them${clears}.`,
			);
		}
	});
	pi.on("session_shutdown", async (_event, ctx) => {
		note.end(ctx);
		reset();
		await closeGoalStore();
	});

	pi.registerCommand(GOAL_COMMAND, {
		description:
			"Set a goal; after each settled run its commands and a judge model check it, and decide whether to continue",
		handler: async (args, ctx) => {
			const command = parseGoalCommand(args);
			if (command.kind === "status") {
				await decisions.refresh(ctx);
				notify(ctx, describeGoal(goal, hasDeskCommand(pi)));
				return;
			}
			if (command.kind === "clear") {
				const cleared = goal;
				goal = null;
				continuations.bump();
				continuations.cancel();
				check.cancel();
				decisions.stop();
				const owner = sessionIdOf(ctx);
				// With no goal in memory (an exhausted one is not loaded), the open goals this session owns are cleared.
				if (cleared ? cleared.id === undefined : !owner) {
					notify(ctx, "Goal cleared");
					return;
				}
				const store = await openStore(
					ctx,
					"Goal cleared in this session. The goal store failed, a stored goal may still be open",
				);
				if (!store) return;
				let targets: Array<
					Pick<ActiveGoal, "id" | "ownerSession" | "workstream" | "decisionId"> & { status: string }
				> = cleared ? [cleared] : [];
				if (!cleared && owner) {
					try {
						targets = store.listGoalsByOwner(owner, [...LOADED_STATUSES, "exhausted"]);
					} catch (error) {
						notify(ctx, `Goal store failed, a stored goal may still be open: ${errorText(error)}`, "warning");
						return;
					}
				}
				const results = targets.map((target) => {
					const result = clearStored(ctx, store, target);
					// The user ended the work of a blocked goal; an active one leaves its workstream as it is.
					if (result === "saved" && target.status === "blocked") {
						withStore(ctx, store, (desk) => syncWorkstream(desk, target.workstream, "done"));
					}
					return [target.workstream, result] as const;
				});
				if (results.some(([, result]) => result === "failed")) return;
				const named = cleared ? [] : results.filter(([, result]) => result === "saved").map(([name]) => name);
				notify(ctx, named.length > 0 ? `Goal cleared (workstream ${named.join(", ")})` : "Goal cleared");
				return;
			}
			if (command.kind === "error") {
				notify(ctx, command.message, "error");
				return;
			}
			if (command.kind === "resume") {
				const owner = sessionIdOf(ctx);
				if (!owner) {
					notify(ctx, "Goal resume failed: this Pi host gives no session id.", "error");
					return;
				}
				const store = await openStore(ctx);
				if (!store) return;
				// No poll acts while the resume runs: the resume withdraws the decision.
				decisions.stop();
				const failed = (message: string) => {
					notify(ctx, `Goal resume failed: ${message}`, "error");
					decisions.watch(ctx);
				};
				const read = (row: Goal): ActiveGoal => {
					const loaded = fromStored(row, store.lastVerdicts(row.id), store.listVerdicts(row.id));
					if (!loaded) throw new Error(`the stored criteria of workstream ${row.workstream} are not readable`);
					return loaded;
				};
				let claimed: ActiveGoal;
				try {
					claimed = read(store.claimGoal(command.workstream, owner));
				} catch (error) {
					failed(errorText(error));
					return;
				}
				// Asked before the goal is current, so a run that settles meanwhile cannot block it.
				const asked = epoch;
				const accepted = await askAcceptance(ctx, claimed.criteria, claimed.acceptedCommands);
				if (epoch !== asked) return;
				// Read again: a check of this session may have changed the row during the
				// dialog, and its counters must not roll back.
				let resumed: ActiveGoal;
				try {
					const row = store.getGoal(claimed.id ?? 0);
					if (row.ownerSession !== owner) {
						failed(`another session took workstream ${row.workstream} during the dialog`);
						return;
					}
					if (row.status !== "active" && row.status !== "blocked") {
						failed(`the goal of workstream ${row.workstream} ended during the dialog`);
						return;
					}
					resumed = read(row);
				} catch (error) {
					failed(errorText(error));
					return;
				}
				// A resume is the user's act: a blocked goal is checked again, and the next
				// check blocks it again when the cause remains. Its desk decision is
				// withdrawn, so an old answer never applies to a later stop: that stop
				// opens a fresh one.
				const patch: GoalPatch = {};
				if (accepted) patch.acceptedCommands = accepted;
				// A goal with no judge model taken (none was set, or a row from before) takes it from the config now.
				const judgeModel = resumed.judgeModel === undefined ? configJudgeModel() : undefined;
				if (judgeModel !== undefined) patch.judgeModel = judgeModel;
				const saved = activate(ctx, store, resumed, patch, {
					failed: (reason) =>
						`Goal resume failed, the goal store could not save it: ${reason}. The goal stays blocked; run /goal resume ${resumed.workstream} again.`,
					sync: accepted !== undefined,
				});
				if (saved !== "saved") {
					decisions.watch(ctx);
					return;
				}
				if (accepted) resumed.acceptedCommands = accepted;
				if (judgeModel !== undefined) resumed.judgeModel = judgeModel;
				const replaced = goal;
				check.cancel();
				continuations.bump();
				continuations.cancel();
				goal = resumed;
				let note = "";
				if (replaced && (replaced.id === undefined || replaced.id !== resumed.id)) {
					const result = replaced.id === undefined ? "saved" : clearStored(ctx, store, replaced);
					if (result === "saved") {
						note = ` The previous goal of this session is cleared (workstream ${replaced.workstream}): ${replaced.title}`;
					}
				}
				notify(ctx, `Goal resumed: ${describeGoal(resumed, hasDeskCommand(pi))}${note}`);
				return;
			}
			const parsed = command.kind === "ticket" ? readTicketGoal(command.path, ctx.cwd) : command;
			if ("error" in parsed) {
				notify(ctx, parsed.error, "error");
				return;
			}
			// A config value above the store limit is capped; the flags were checked by the parser.
			const config = loadGoalConfig();
			const maxTurns = command.maxTurns ?? Math.min(config.maxTurns, LIMITS.maxTurns);
			const maxAttempts = command.maxAttempts ?? Math.min(config.maxAttemptsPerCriterion, LIMITS.maxAttempts);
			const maxStaleRuns = command.maxStaleRuns ?? Math.min(config.maxStaleRuns, LIMITS.maxStaleRuns);
			const maxCostUsd = command.maxCostUsd ?? Math.min(config.maxCostUsd, LIMITS.maxCostUsd);
			// Taken now and kept with the goal: a config change during the goal has no effect on it.
			const judgeModel = configJudgeModel();
			const stopOnRegression = command.stopOnRegression ?? config.stopOnRegression;
			const owner = sessionIdOf(ctx);
			const workstream =
				command.workstream ??
				defaultWorkstream(
					ctx.cwd,
					parsed.title,
					`goal-${(owner ?? "session").slice(0, 8)}`,
					command.kind === "ticket" ? command.path : undefined,
				);
			// Asked before the goal is current, so a run that settles meanwhile cannot block it.
			const asked = epoch;
			const accepted = await askAcceptance(ctx, parsed.criteria, undefined);
			if (epoch !== asked) return;
			// A goal the store never saved works in memory and makes no more store calls.
			const store = owner
				? await openStore(ctx, "Goal store failed, the goal is kept in this session only")
				: undefined;
			if (epoch !== asked) return;
			// The store decides first: a goal it refuses leaves the current goal as it was.
			let id: number | undefined;
			// The cost of the session before the goal is not the goal's.
			let createdAt = new Date().toISOString();
			if (owner && store) {
				try {
					const row = store.createGoal({
						workstream,
						title: clip(parsed.title, LIMITS.goalTitle),
						criteria: parsed.criteria,
						ownerSession: owner,
						maxTurns,
						maxAttempts,
						maxStaleRuns,
						maxCostUsd,
						...(judgeModel === undefined ? {} : { judgeModel }),
						stopOnRegression,
					});
					id = row.id;
					createdAt = row.createdAt || createdAt;
				} catch (error) {
					notSet(ctx, error, workstream);
					return;
				}
			}
			const replaced = goal;
			check.cancel();
			continuations.bump();
			continuations.cancel();
			const created: ActiveGoal = {
				text: goalText(parsed),
				title: parsed.title,
				criteria: parsed.criteria,
				maxTurns,
				continuations: 0,
				status: "active",
				lastVerdicts: new Map(),
				decided: new Map(),
				acceptedCommands: accepted,
				workstream,
				ownerSession: owner,
				id,
				costUsed: 0,
				costCheckedAt: createdAt,
				maxAttempts,
				maxStaleRuns,
				attempts: {},
				staleRuns: 0,
				stopOnRegression,
				maxCostUsd,
			};
			if (judgeModel !== undefined) created.judgeModel = judgeModel;
			goal = created;
			// A goal on the same workstream is cleared by createGoal; one on another workstream here.
			if (replaced && replaced.workstream.toLowerCase() !== workstream.toLowerCase()) {
				clearStored(ctx, store, replaced);
			} else if (replaced && store) {
				decisions.close(ctx, store, replaced.decisionId);
			}
			if (id !== undefined && store) {
				try {
					if (accepted) store.updateGoal(id, { acceptedCommands: accepted }, owner);
					syncWorkstream(store, workstream, "active", parsed.title);
				} catch (error) {
					notify(ctx, `Goal set, but a store write failed: ${errorText(error)}`, "warning");
				}
			}
			// A bad config value gives the default limit; the user is told, not left to guess.
			if (command.maxCostUsd === undefined && config.invalidMaxCostUsd !== undefined) {
				notify(
					ctx,
					`mono-goal config: maxCostUsd ${config.invalidMaxCostUsd} is not a number above 0, so the default cost limit ${formatUsd(DEFAULT_MAX_COST_USD)} applies.`,
					"warning",
				);
			}
			const label = maxTurns === 1 ? "continuation" : "continuations";
			notify(
				ctx,
				`Goal set (max ${maxTurns} ${label}, max cost ${formatUsd(maxCostUsd)}, workstream ${workstream}): ${parsed.title}`,
			);
		},
	});

	pi.on("agent_settled", async (event, ctx) => {
		// The run is over: its start id must not cover the next run too.
		const startLeafId = runStart;
		runStart = undefined;
		const failed = compactionFailed;
		compactionFailed = false;
		await check.run(event, ctx, startLeafId, failed);
	});
}
