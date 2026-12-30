/**
 * mono-goal — Pi extension. `/goal` sets a goal: a title and criteria. After
 * each settled agent run (`agent_settled`) a side call to the judge model
 * gives one verdict per judgment criterion, from the evidence of that run.
 * The goal is achieved only when every criterion passes. Otherwise, while the
 * continuation budget is not spent, the extension sends a follow-up that
 * names each criterion that the agent can fix. The budget is `maxTurns`
 * (default 3). When only the user can change what is still open, the goal is
 * blocked: no follow-up is sent and the budget is not used.
 *
 * A command criterion runs its shell command after each settled run, in the
 * project directory, with the bash guard rules. Exit code 0 is a pass. The
 * user accepts each command text before it runs the first time.
 *
 * The goal is stored in the desk file (`@hs1n/mono-desk-store`) under a desk
 * workstream. The session that owns it reloads it at `session_start`; another
 * session takes it with `/goal resume <workstream>`.
 */

import { createLocalBashOperations, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey } from "@earendil-works/pi-tui";
import {
	DeskError,
	type DeskStore,
	type Goal,
	type GoalPatch,
	type GoalVerdict,
	LIMITS,
	type WorkstreamStatus,
} from "@hs1n/mono-desk-store";
import { recordSideCallUsage, resolveSideCall } from "@hs1n/mono-sidecall";
import { defaultWorkstream, describeGoal, type GoalSnapshot, parseGoalCommand } from "./command.js";
import { capOutputTails, commandCriteria, runCommandCriteria, showCommand, unacceptedCommands } from "./commands.js";
import { loadGoalConfig, loadGuardOptions } from "./config.js";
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
import { closeGoalStore, goalStore } from "./store.js";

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

/** True only in the interactive terminal UI: a dialog there has a person to answer it. */
function hasInteractiveUI(ctx: ExtensionContext): boolean {
	try {
		if (!ctx.hasUI) return false;
		return ctx.mode === undefined || ctx.mode === "tui";
	} catch {
		return false;
	}
}

export const ACCEPT_COMMANDS = "Run these commands";
export const DECLINE_COMMANDS = "Do not run them";

/**
 * Ask the user to accept each command criterion whose exact text is not
 * accepted yet. Returns the accepted map with the new commands, or undefined
 * when nothing new is accepted. Without an interactive UI nothing is asked:
 * those criteria stay `unknown` and the goal blocks at its next check.
 */
async function askAcceptance(
	ctx: ExtensionContext,
	criteria: readonly Criterion[],
	accepted: Readonly<Record<string, string>>,
): Promise<Record<string, string> | undefined> {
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
			`Goal commands\nmono-goal runs these commands in ${ctx.cwd} after each settled run, with the bash guard rules:\n${list}`,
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
	const next = { ...accepted };
	for (const criterion of open) next[criterion.id] = criterion.command;
	return next;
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

/** The goal of this session: the snapshot `describeGoal` shows, plus the criteria the check judges. */
interface ActiveGoal extends GoalSnapshot {
	title: string;
	criteria: Criterion[];
	/** The last verdict of each criterion, from the judge or a command. It is the previous verdict at the next check. */
	lastVerdicts: Map<string, CriterionVerdict>;
	/** Criterion id to the exact command text the user accepted. */
	acceptedCommands: Record<string, string>;
	workstream: string;
	/** The Pi session id that owns the goal in the store. */
	ownerSession?: string;
	/** The id of the stored goal; undefined when the store could not save it. */
	id?: number;
}

/** The statuses of a goal that the session that owns it loads again. */
const LOADED_STATUSES = ["active", "blocked"] as const;

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The session id, or undefined when the host gives none. */
function sessionIdOf(ctx: ExtensionContext): string | undefined {
	try {
		return ctx.sessionManager.getSessionId() || undefined;
	} catch {
		return undefined;
	}
}

/** `text` cut to `max` UTF-16 units, as a store limit counts them, without splitting a surrogate pair. */
function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	let cut = "";
	for (const char of text) {
		if (cut.length + char.length > max - 1) break;
		cut += char;
	}
	return `${cut}…`;
}

/**
 * An in-memory goal from its stored row and the latest verdict of each criterion.
 * Undefined when the stored criteria are not readable: such a goal could never be judged.
 */
function fromStored(row: Goal, verdicts: ReturnType<DeskStore["lastVerdicts"]>): ActiveGoal | undefined {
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
	const goal: ActiveGoal = {
		text: goalText({ title: row.title, criteria }),
		title: row.title,
		criteria,
		maxTurns: row.maxTurns,
		continuations: row.continuations,
		status: row.status === "blocked" || row.status === "exhausted" ? row.status : "active",
		lastVerdicts,
		acceptedCommands: { ...(row.acceptedCommands ?? {}) },
		workstream: row.workstream,
		ownerSession: row.ownerSession,
		id: row.id,
	};
	if (row.blockedReason) goal.blockedReason = row.blockedReason;
	return goal;
}

/**
 * Set the workstream's status. A new workstream also gets `next`. No `source`
 * is written: a source would mark the session as the workstream's tracker.
 */
function syncWorkstream(store: DeskStore, name: string, status: WorkstreamStatus, next?: string): void {
	let isNew = false;
	try {
		store.getWorkstream(name);
	} catch (error) {
		if (!(error instanceof DeskError && error.message.endsWith("not found"))) throw error;
		isNew = true;
	}
	const patch = isNew && next ? { status, next: clip(next, LIMITS.next) } : { status };
	store.upsertWorkstream(name, patch, { by: "agent" });
}

/** The label of a verdict: `regression` for a pass that now fails, else the verdict value. */
function verdictLabel(verdict: CriterionVerdict): string {
	return verdict.regression ? "regression" : verdict.verdict;
}

/** One line for a criterion that did not pass: `c2 (fail): <reason>`. */
function verdictLine(verdict: CriterionVerdict): string {
	return `${verdict.id} (${verdictLabel(verdict)}): ${verdict.reason}`;
}

/** `text` in a code fence longer than any backtick run in it. */
function fenced(text: string): string {
	const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longest + 1);
	return `${fence}\n${text}\n${fence}`;
}

/** The continuation text. `notPassed` has its output tails cut already. */
function continuePrompt(goal: ActiveGoal, notPassed: CriterionVerdict[]): string {
	let judged = false;
	let commands = false;
	const lines = notPassed.map((verdict) => {
		const criterion = goal.criteria.find((c) => c.id === verdict.id);
		if (criterion?.kind === "command") commands = true;
		else judged = true;
		const command = criterion?.command ? `\n  Command: ${showCommand(criterion.command)}` : "";
		const line = `- ${verdict.id} (${verdictLabel(verdict)}): ${criterion?.text ?? ""}${command}\n  Reason: ${verdict.reason}`;
		return verdict.outputTail ? `${line}\n  Output (end):\n${fenced(verdict.outputTail)}` : line;
	});
	const next: string[] = [];
	if (judged) {
		next.push(
			"The next check reads only the tool calls and results of your next run. Show tool evidence again for each criterion named here.",
		);
	}
	if (commands) next.push("The next check runs each command criterion again itself, after your next run.");
	return `Goal check: the goal is not achieved yet.

Goal: ${goal.title}

Criteria that did not pass:
${lines.join("\n")}

${next.join("\n")}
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

	// Bumped by each reset, so a goal loaded at session_start for an earlier session is dropped.
	let epoch = 0;

	const cancelCheck = () => {
		const active = check;
		check = undefined;
		active?.controller.abort();
	};

	/** The store, or undefined after a notice. The goal then works in this session only. */
	const openStore = async (ctx: ExtensionContext): Promise<DeskStore | undefined> => {
		try {
			return await goalStore();
		} catch (error) {
			storeFailed(ctx, error);
			return undefined;
		}
	};

	const storeFailed = (ctx: ExtensionContext, error: unknown) => {
		notify(ctx, `Goal store failed, the goal is kept in this session only: ${errorText(error)}`, "warning");
	};

	/** Run `write` on the store; a store error is a notice, never a failure. */
	const withStore = (ctx: ExtensionContext, store: DeskStore | undefined, write: (store: DeskStore) => void) => {
		if (!store) return;
		try {
			write(store);
		} catch (error) {
			storeFailed(ctx, error);
		}
	};

	/** Save the goal's state, and the verdicts of this check when given. */
	const saveGoal = (
		ctx: ExtensionContext,
		store: DeskStore | undefined,
		saved: ActiveGoal,
		patch: GoalPatch,
		verdicts: GoalVerdict[] = [],
	) => {
		const id = saved.id;
		if (id === undefined) return;
		withStore(ctx, store, (desk) => {
			if (verdicts.length > 0) desk.recordVerdicts(id, verdicts);
			desk.updateGoal(id, patch, saved.ownerSession);
		});
	};

	/**
	 * Check that this session still owns the stored goal. When another session
	 * took it, or it was cleared or achieved there, this session drops it.
	 */
	const stillOwned = (ctx: ExtensionContext, store: DeskStore | undefined, owned: ActiveGoal): boolean => {
		if (!store || owned.id === undefined) return true;
		let row: Goal | undefined;
		try {
			row = store.getGoal(owned.id);
		} catch (error) {
			if (!(error instanceof DeskError && error.message.endsWith("not found"))) {
				storeFailed(ctx, error);
				return true;
			}
		}
		let message: string | undefined;
		if (row && row.ownerSession !== owned.ownerSession) {
			message = `Goal moved to another session (workstream ${owned.workstream}). This session stops its checks.`;
		} else if (!row || row.status === "achieved" || row.status === "cleared") {
			message = `Goal ended in another session (workstream ${owned.workstream}). This session stops its checks.`;
		}
		if (!message) return true;
		if (goal === owned) {
			goal = null;
			generation += 1;
		}
		notify(ctx, message, "warning");
		return false;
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
	) => {
		stopped.status = "blocked";
		stopped.blockedReason = reason;
		saveGoal(
			ctx,
			store,
			stopped,
			{ status: "blocked", blockedReason: clip(reason, LIMITS.blockedReason), continuations: stopped.continuations },
			verdicts,
		);
		if (stopped.id !== undefined)
			withStore(ctx, store, (desk) => syncWorkstream(desk, stopped.workstream, "blocked"));
		notify(ctx, `Goal blocked, it needs the user: ${reason}`, "warning");
	};

	/**
	 * Clear a stored goal that this session replaces with another one. A goal that
	 * another session took, or that is closed or gone, is not this session's to clear.
	 */
	const clearReplaced = (ctx: ExtensionContext, store: DeskStore | undefined, replaced: ActiveGoal | null) => {
		const id = replaced?.id;
		if (!replaced || id === undefined) return;
		withStore(ctx, store, (desk) => {
			let row: Goal;
			try {
				row = desk.getGoal(id);
			} catch (error) {
				if (error instanceof DeskError && error.message.endsWith("not found")) return;
				throw error;
			}
			if (row.ownerSession !== replaced.ownerSession || row.status === "achieved" || row.status === "cleared")
				return;
			desk.updateGoal(id, { status: "cleared" }, replaced.ownerSession);
		});
	};

	/** Memory only: the stored goal keeps its status, so the session that owns it loads it again. */
	const reset = () => {
		goal = null;
		generation += 1;
		epoch += 1;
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
			if (sentFor.id !== undefined) {
				const store = await openStore(ctx);
				if (goal === sentFor && stillOwned(ctx, store, sentFor)) {
					const patch: GoalPatch = { continuations: sentFor.continuations };
					if (sentFor.status === "active") patch.status = "active";
					saveGoal(ctx, store, sentFor, patch);
				}
			}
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

	// The goals this session owns come back; the next settled run checks them, nothing starts now.
	pi.on("session_start", async (_event, ctx) => {
		reset();
		const started = epoch;
		const owner = sessionIdOf(ctx);
		if (!owner) return;
		const store = await openStore(ctx);
		if (!store) return;
		let loaded: ActiveGoal | undefined;
		withStore(ctx, store, (desk) => {
			// Newest first: a session holds one goal in memory.
			const [row] = desk.listGoalsByOwner(owner, [...LOADED_STATUSES]);
			if (!row) return;
			loaded = fromStored(row, desk.lastVerdicts(row.id));
			if (!loaded) {
				notify(
					ctx,
					`Goal not loaded (workstream ${row.workstream}): its stored criteria are not readable.`,
					"warning",
				);
			}
		});
		// A goal the user set meanwhile, or a later reset, wins.
		if (!loaded || epoch !== started || goal) return;
		goal = loaded;
		notify(ctx, `Goal restored: ${describeGoal(loaded)}`);
	});
	pi.on("session_shutdown", async () => {
		reset();
		await closeGoalStore();
	});

	pi.registerCommand(GOAL_COMMAND, {
		description:
			"Set a goal; after each settled run its commands and a judge model check it, and decide whether to continue",
		handler: async (args, ctx) => {
			const command = parseGoalCommand(args);
			if (command.kind === "status") {
				notify(ctx, describeGoal(goal));
				return;
			}
			if (command.kind === "clear") {
				const cleared = goal;
				goal = null;
				generation += 1;
				cancelCheck();
				if (cleared?.id !== undefined) clearReplaced(ctx, await openStore(ctx), cleared);
				notify(ctx, "Goal cleared");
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
				let resumed: ActiveGoal;
				try {
					const row = store.claimGoal(command.workstream, owner);
					const read = fromStored(row, store.lastVerdicts(row.id));
					if (!read) throw new Error(`the stored criteria of workstream ${row.workstream} are not readable`);
					resumed = read;
				} catch (error) {
					notify(ctx, `Goal resume failed: ${errorText(error)}`, "error");
					return;
				}
				// Asked before the goal is current, so a run that settles meanwhile cannot block it.
				const asked = epoch;
				const accepted = await askAcceptance(ctx, resumed.criteria, resumed.acceptedCommands);
				if (epoch !== asked) return;
				if (accepted) {
					// The user gave what the goal waited for: a blocked goal is checked again.
					// Written whole, since a check may have blocked the stored row during the dialog.
					resumed.acceptedCommands = accepted;
					resumed.status = "active";
					delete resumed.blockedReason;
					saveGoal(ctx, store, resumed, { acceptedCommands: accepted, status: "active", blockedReason: null });
					withStore(ctx, store, (desk) => syncWorkstream(desk, resumed.workstream, "active"));
				}
				const replaced = goal;
				cancelCheck();
				generation += 1;
				goal = resumed;
				if (replaced && replaced.id !== resumed.id) clearReplaced(ctx, store, replaced);
				notify(ctx, `Goal resumed: ${describeGoal(resumed)}`);
				return;
			}
			const parsed = command.kind === "ticket" ? readTicketGoal(command.path, ctx.cwd) : command;
			if ("error" in parsed) {
				notify(ctx, parsed.error, "error");
				return;
			}
			const maxTurns = command.maxTurns ?? loadGoalConfig().maxTurns;
			const owner = sessionIdOf(ctx);
			const workstream =
				command.workstream ??
				defaultWorkstream(
					parsed.title,
					`goal-${(owner ?? "session").slice(0, 8)}`,
					command.kind === "ticket" ? command.path : undefined,
				);
			// Asked before the goal is current, so a run that settles meanwhile cannot block it.
			const asked = epoch;
			const accepted = (await askAcceptance(ctx, parsed.criteria, {})) ?? {};
			if (epoch !== asked) return;
			const replaced = goal;
			cancelCheck();
			generation += 1;
			const created: ActiveGoal = {
				text: goalText(parsed),
				title: parsed.title,
				criteria: parsed.criteria,
				maxTurns,
				continuations: 0,
				status: "active",
				lastVerdicts: new Map(),
				acceptedCommands: accepted,
				workstream,
				ownerSession: owner,
			};
			goal = created;
			const store = owner ? await openStore(ctx) : undefined;
			// A goal on the same workstream is cleared by createGoal; one on another workstream here.
			if (replaced && replaced.workstream.toLowerCase() !== workstream.toLowerCase()) {
				clearReplaced(ctx, store, replaced);
			}
			if (owner) {
				withStore(ctx, store, (desk) => {
					created.id = desk.createGoal({
						workstream,
						title: clip(parsed.title, LIMITS.goalTitle),
						criteria: parsed.criteria,
						ownerSession: owner,
						maxTurns,
					}).id;
					if (Object.keys(accepted).length > 0) desk.updateGoal(created.id, { acceptedCommands: accepted }, owner);
					syncWorkstream(desk, workstream, "active", parsed.title);
				});
			}
			const label = maxTurns === 1 ? "continuation" : "continuations";
			notify(ctx, `Goal set (max ${maxTurns} ${label}, workstream ${workstream}): ${parsed.title}`);
		},
	});

	pi.on("agent_settled", async (event, ctx) => {
		// The run is over: its start id must not cover the next run too.
		const startLeafId = runStart;
		runStart = undefined;
		const current = goal;
		if (check || !current || current.status !== "active" || event.aborted) return;

		const commands = commandCriteria(current.criteria);
		const controller = new AbortController();
		// Read fresh at each check: the user can fix the config after the notice.
		const judgment = current.criteria.filter((criterion) => criterion.kind === "judgment");
		const judgmentIds = judgment.map((criterion) => criterion.id);
		let judged: CriterionVerdict[] | undefined;
		let call: (() => ReturnType<typeof judgeGoal>) | undefined;
		// Set when the judge cannot run this time: the notice, or "" for a silent skip.
		// It skips only the judge; command criteria still run.
		let skip: string | undefined;
		if (judgment.length > 0) {
			const sessionModel = ctx.model;
			if (!lastAssistantText(ctx)) {
				skip = "";
			} else if (!sessionModel) {
				skip = "Goal check skipped: no session model is selected.";
			} else {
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
		generation += 1;
		// Told apart from a cancel, so the user sees a hung provider as one.
		let timedOut = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		// Escape while the commands run: the check stops and records nothing.
		let escaped = false;
		let stopListening = () => {};
		// The goal's state and this check's verdicts, as the judge and the commands gave them, are saved below.
		const record: GoalVerdict[] = [];
		try {
			const store = current.id !== undefined ? await openStore(ctx) : undefined;
			if (check !== mine || goal !== current) return;
			// Only the session that owns the goal checks it and sends continuations.
			if (!stillOwned(ctx, store, current)) return;

			// Commands run first, with their own time limit, before the judge and its early returns.
			let ran: CriterionVerdict[] = [];
			if (commands.length > 0) {
				stopListening = listenForEscape(ctx, () => {
					escaped = true;
					controller.abort();
				});
				const result = await runCommandCriteria({
					criteria: current.criteria,
					accepted: current.acceptedCommands,
					cwd: ctx.cwd,
					timeoutSec: loadGoalConfig().commandTimeoutSec,
					guard: loadGuardOptions(),
					exec: createLocalBashOperations().exec,
					signal: controller.signal,
				});
				stopListening();
				if (result.cancelled) {
					if (escaped && check === mine && goal === current) notify(ctx, "Goal check cancelled");
					return;
				}
				if (check !== mine || goal !== current) return;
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
				if (check !== mine || goal !== current) return;
				if (!stillOwned(ctx, store, current)) return;
				if (result.ok) {
					judged = result.verdicts;
					fromJudge = result.verdicts;
				} else {
					judgeFailure = timedOut ? `judge call timed out after ${JUDGE_TIMEOUT_MS / 1000}s` : result.message;
				}
			}
			if (check !== mine || goal !== current) return;

			// A fail from new evidence after a pass is a regression. Then the new
			// verdicts replace the stored ones; a made-up verdict does not.
			const withRegression = (verdict: CriterionVerdict): CriterionVerdict => {
				const before = current.lastVerdicts.get(verdict.id);
				const regression = verdict.verdict === "fail" && before?.verdict === "pass" && !verdict.synthetic;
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
				// The same verdicts as the carry-over, so a reloaded goal compares with them.
				record.push({
					criterionId: id,
					verdict: value,
					reason: clampReason(reason),
					...(verdict.regression ? { regression: true } : {}),
				});
			}

			if (judgeFailure !== undefined) {
				saveGoal(ctx, store, current, { continuations: current.continuations }, record);
				notify(ctx, `Goal check failed: ${judgeFailure}`, "warning");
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
				// The judge did not run, so the goal can be neither achieved nor blocked now.
				saveGoal(ctx, store, current, { continuations: current.continuations }, record);
				if (skip) notify(ctx, skip, "warning");
				return;
			}
			if (notPassed.length === 0 && current.criteria.length > 0) {
				goal = null;
				generation += 1;
				saveGoal(ctx, store, current, { status: "achieved", continuations: current.continuations }, record);
				if (current.id !== undefined)
					withStore(ctx, store, (desk) => syncWorkstream(desk, current.workstream, "done"));
				notify(ctx, `Goal achieved: ${current.title}`);
				return;
			}
			const summary = notPassed.map(verdictLine).join("; ");
			if (fixable.length === 0) {
				stopForUser(ctx, store, current, summary, record);
				return;
			}
			if (skip) notify(ctx, skip, "warning");
			if (current.continuations >= current.maxTurns) {
				current.status = "exhausted";
				saveGoal(ctx, store, current, { status: "exhausted", continuations: current.continuations }, record);
				const label = current.maxTurns === 1 ? "continuation" : "continuations";
				notify(ctx, `Goal not met after ${current.maxTurns} ${label}: ${summary}`, "warning");
				return;
			}

			current.continuations += 1;
			// Saved before the send, so a reload never gives back a continuation already sent.
			saveGoal(ctx, store, current, { continuations: current.continuations }, record);
			queued.set(generation, current);
			notify(ctx, `Goal not met (${current.continuations}/${current.maxTurns}): ${summary}`);
			const shown = capOutputTails(fixable);
			pi.sendMessage(
				{
					customType: GOAL_CONTINUE_MESSAGE_TYPE,
					content: continuePrompt(current, shown),
					display: true,
					details: {
						goal: current.text,
						continuation: current.continuations,
						maxTurns: current.maxTurns,
						reason: summary,
						verdicts: shown,
						generation,
					},
				},
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		} finally {
			clearTimeout(timer);
			stopListening();
			if (check === mine) check = undefined;
		}
	});
}
