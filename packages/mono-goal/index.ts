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

import { homedir } from "node:os";
import { join } from "node:path";
import { createLocalBashOperations, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey } from "@earendil-works/pi-tui";
import {
	type AcceptedCommands,
	type Decision,
	DeskError,
	type DeskStore,
	type Goal,
	GoalOwnedError,
	type GoalPatch,
	type GoalVerdict,
	isUndoable,
	LIMITS,
	type WorkstreamStatus,
} from "@hs1n/mono-desk-store";
import { recordSideCallUsage, resolveSideCall } from "@hs1n/mono-sidecall";
import { defaultWorkstream, describeGoal, formatUsd, type GoalSnapshot, parseGoalCommand } from "./command.js";
import {
	acceptedFor,
	type CommandCriterion,
	capOutputTails,
	commandCriteria,
	realFolder,
	runCommandCriteria,
	showCommand,
	unacceptedCommands,
} from "./commands.js";
import { loadGoalConfig, loadGuardOptions } from "./config.js";
import { costSince } from "./cost.js";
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
import { canRevive, evaluateStops, type LimitName, type LimitStop, limitReason } from "./limits.js";
import { closeGoalStore, goalStore, onGoalStoreReset } from "./store.js";

/** The result of a guarded write: saved, lost (another session owns the goal, or it is closed) or failed (a store error). */
type SaveResult = "saved" | "lost" | "failed";

export const GOAL_COMMAND = "goal";
export const GOAL_CONTINUE_MESSAGE_TYPE = "mono-goal-continue";
/** The note to the agent that the user wants new criteria. It starts no turn. */
export const GOAL_DECISION_MESSAGE_TYPE = "mono-goal-decision";

/** How often the owner session reads the desk decision of its stopped goal: the cadence of the desk watcher. */
export const DECISION_POLL_MS = 3000;
export const DECISION_CONTINUE = "Continue with a new budget";
export const DECISION_CHANGE = "Change the criteria";
export const DECISION_STOP = "Stop the goal";
/** The options of a goal's desk decision, in the order mono-goal writes them. */
const DECISION_OPTIONS = [DECISION_CONTINUE, DECISION_CHANGE, DECISION_STOP] as const;
/** The end of a command's output that the decision context shows. */
const DECISION_TAIL_LIMIT = 300;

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

/** The goal of this session: the snapshot `describeGoal` shows, plus the criteria the check judges. */
interface ActiveGoal extends GoalSnapshot {
	title: string;
	criteria: Criterion[];
	/** The last verdict of each criterion, from the judge or a command. It is the previous verdict at the next check. */
	lastVerdicts: Map<string, CriterionVerdict>;
	/** The last `pass` or `fail` of each criterion: a regression compares with it, so an `unknown` between does not hide one. */
	decided: Map<string, "pass" | "fail">;
	/** The commands the user accepted, and the folder they apply in. */
	acceptedCommands?: AcceptedCommands;
	workstream: string;
	/** The Pi session id that owns the goal in the store. */
	ownerSession?: string;
	/** The id of the stored goal; undefined when the store could not save it. */
	id?: number;
	costUsed: number;
	/** The newest session entry time already in `costUsed`. */
	costCheckedAt: string;
	maxAttempts: number;
	maxStaleRuns: number;
	attempts: Record<string, number>;
	staleRuns: number;
	/** The criteria the agent could fix that failed at the last full check; undefined before it. */
	failing?: string[];
	/** The limits that stopped the goal, in this session only. A defused continuation may lift some. */
	stopLimits?: LimitName[];
	/** The criteria the agent could fix that failed at the latest check, also one where the judge was skipped. In this session only. */
	latestFixable?: string[];
	/** The judge model (`provider/id`) taken when the goal was set; undefined: none was set. */
	judgeModel?: string;
	/** Stop at the first regression; taken when the goal was set. */
	stopOnRegression: boolean;
}

/** What a limit stop gives its desk decision: the limits that hold, the stop sentence and the open verdicts. */
interface LimitStopInfo {
	limits: LimitName[];
	head: string;
	open: CriterionVerdict[];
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

/** True for the store's "not found" error: the row is gone, not locked. */
function isNotFound(error: unknown): boolean {
	return error instanceof DeskError && error.message.endsWith("not found");
}

/** The end of a command output on one line, at most `DECISION_TAIL_LIMIT` code points. */
function shortTail(tail: string): string {
	const chars = Array.from(tail.replace(/\s+/g, " ").trim());
	return chars.length > DECISION_TAIL_LIMIT ? `…${chars.slice(-DECISION_TAIL_LIMIT).join("")}` : chars.join("");
}

/** Regressions first, then fails, then the rest: the order of importance in a decision. */
function importance(verdict: CriterionVerdict): number {
	if (verdict.regression) return 0;
	return verdict.verdict === "fail" ? 1 : 2;
}

/**
 * The context of a stop's desk decision, at most `LIMITS.context` long: the
 * limit that stopped the goal and the cost come first. Then each open
 * criterion gets one line with its verdict and reason, regressions first.
 * The room that is left goes, in that order, to the criterion text, the exit
 * code and the end of the output of each one. A criterion line that does not
 * fit is counted, not cut.
 */
export function decisionContext(
	goal: Pick<GoalSnapshot, "continuations" | "maxTurns" | "costUsed" | "maxCostUsd" | "workstream"> & {
		criteria: readonly Criterion[];
	},
	head: string,
	open: readonly CriterionVerdict[],
): string {
	const used = formatUsd(goal.costUsed ?? 0);
	const cost = goal.maxCostUsd === undefined ? `${used}, no cost limit` : `${used} of ${formatUsd(goal.maxCostUsd)}`;
	// Room for the count of the criteria left out.
	const room = LIMITS.context - 40;
	const header = clip(
		`Stopped by: ${head}\nCost used: ${cost}\nContinuations: ${goal.continuations} of ${goal.maxTurns}\nWorkstream: ${goal.workstream ?? ""}\nOpen criteria:`,
		room,
	);
	const sorted = [...open].sort((a, b) => importance(a) - importance(b));
	let length = header.length;
	const shown: Array<{ verdict: CriterionVerdict; line: string; details: string[] }> = [];
	for (const verdict of sorted) {
		const line = `\n- ${verdict.id} (${verdictLabel(verdict)}): ${clampReason(verdict.reason)}`;
		if (length + line.length > room) break;
		length += line.length;
		shown.push({ verdict, line, details: [] });
	}
	const left = sorted.length - shown.length;
	const add = (entry: (typeof shown)[number], detail: string) => {
		if (length + detail.length > room) return;
		length += detail.length;
		entry.details.push(detail);
	};
	for (const entry of shown) {
		const criterion = goal.criteria.find((c) => c.id === entry.verdict.id);
		if (criterion?.text) add(entry, `\n  Criterion: ${clampReason(criterion.text)}`);
	}
	for (const entry of shown) {
		if (entry.verdict.exitCode !== undefined) add(entry, `\n  Exit code: ${entry.verdict.exitCode}`);
	}
	for (const entry of shown) {
		if (entry.verdict.outputTail) add(entry, `\n  Output (end): ${shortTail(entry.verdict.outputTail)}`);
	}
	let text = header + shown.map((entry) => entry.line + entry.details.join("")).join("");
	if (left > 0) text += `\n[${left} more ${left === 1 ? "criterion" : "criteria"} not shown]`;
	return clip(text, LIMITS.context);
}

/**
 * Every open criterion of a stop for its desk decision: the verdict of this
 * check when it has one (with its regression, exit code and output), else the
 * last verdict, else `unknown`. A check where the judge failed or was skipped
 * thus still names the judgment criteria.
 */
function stopVerdicts(goal: ActiveGoal, fresh: readonly CriterionVerdict[]): CriterionVerdict[] {
	return goal.criteria
		.map(
			(criterion): CriterionVerdict =>
				fresh.find((verdict) => verdict.id === criterion.id) ??
				goal.lastVerdicts.get(criterion.id) ?? { id: criterion.id, verdict: "unknown", reason: "no verdict yet" },
		)
		.filter((verdict) => verdict.verdict !== "pass")
		.map((verdict) => ({ ...verdict, reason: clampReason(verdict.reason) }));
}

/** The question of a goal's desk decision. */
function decisionQuestion(goal: Pick<ActiveGoal, "title">): string {
	return clip(`Goal stopped: ${goal.title.replace(/\s+/g, " ").trim()}`, LIMITS.question);
}

/** Whether `options` are the options mono-goal wrote, in its order. */
function sameOptions(options: readonly string[]): boolean {
	return options.length === DECISION_OPTIONS.length && options.every((option, i) => option === DECISION_OPTIONS[i]);
}

/** The stop sentence of a blocked reason, without its `Open:` part. */
function stopHead(reason: string | undefined): string {
	const text = reason ?? "";
	const at = text.indexOf(". Open: ");
	return at === -1 ? text : text.slice(0, at);
}

/** The criteria that did not pass at their last verdict; one with no verdict is open. All of them when none is open. */
function openVerdicts(goal: ActiveGoal): CriterionVerdict[] {
	const all = goal.criteria.map(
		(criterion): CriterionVerdict =>
			goal.lastVerdicts.get(criterion.id) ?? { id: criterion.id, verdict: "unknown", reason: "no verdict yet" },
	);
	const open = all.filter((verdict) => verdict.verdict !== "pass");
	return open.length > 0 ? open : all;
}

export default function (pi: ExtensionAPI): void {
	let goal: ActiveGoal | null = null;
	let check: { controller: AbortController } | undefined;
	// Bumped whenever a queued continuation stops applying: the goal is set,
	// cleared or achieved, the user starts a run, or a newer check begins. Pi
	// defers a continuation sent from agent_settled until input the user gave
	// meanwhile has run, so it can arrive stale.
	let generation = 0;
	// The goal each queued continuation was counted against, and the criteria it
	// named, by its generation. A continuation defused before it ran gives its
	// count and its attempts back.
	const queued = new Map<number, { goal: ActiveGoal; ids: string[] }>();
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

	/** Run `write` on the store; a store error is a notice, never a failure. */
	const withStore = (ctx: ExtensionContext, store: DeskStore | undefined, write: (store: DeskStore) => void) => {
		if (!store) return;
		try {
			write(store);
		} catch (error) {
			storeFailed(ctx, error);
		}
	};

	/** The notice for a goal that another session took, or that ended there. */
	const dropLost = (ctx: ExtensionContext, lost: ActiveGoal, message: string) => {
		if (goal === lost) {
			goal = null;
			generation += 1;
		}
		notify(ctx, message, "warning");
	};

	const movedMessage = (workstream: string) =>
		`Goal moved to another session (workstream ${workstream}). This session stops its checks.`;
	const endedMessage = (workstream: string) =>
		`Goal ended in another session (workstream ${workstream}). This session stops its checks.`;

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
		const opened = saved === "saved" && limit && store ? openDecision(store, stopped, limit) : undefined;
		const waits =
			stopped.decisionId !== undefined
				? `${/[.!?]$/.test(reason) ? "" : "."} ${waitingNote(stopped.decisionId)}`
				: "";
		notify(ctx, `Goal blocked, it needs the user: ${reason}${waits}`, "warning");
		if (opened === "lost") {
			dropLost(ctx, stopped, movedMessage(stopped.workstream));
			return;
		}
		if (opened !== undefined && opened !== "opened") {
			notify(ctx, `Goal stays blocked, mono-goal could not open a desk decision: ${opened.error}`, "warning");
		}
		// A decision kept from an earlier stop is polled again, also after a block for the user.
		watchDecision(ctx);
	};

	/** The note of a blocked goal on the desk decision it waits on. */
	const waitingNote = (id: number) => `Waiting on desk decision #${id}; answer it with /desk.`;

	/**
	 * Open the one desk decision of a goal that a limit stopped. A decision that
	 * is still open, or answered and not acted on yet, stays: a second stop
	 * opens no second decision and changes nothing in the desk.
	 */
	const openDecision = (
		store: DeskStore,
		stopped: ActiveGoal,
		limit: LimitStopInfo,
	): "opened" | "lost" | { error: string } | undefined => {
		const goalId = stopped.id;
		const owner = stopped.ownerSession;
		if (goalId === undefined || !owner) return undefined;
		const old = stopped.decisionId;
		if (old !== undefined) {
			let keep: boolean;
			try {
				keep = store.getDecision(old).status !== "withdrawn";
			} catch (error) {
				// Fail closed on a read error: a second decision is worse than none.
				keep = !isNotFound(error);
			}
			if (keep) return undefined;
		}
		const result = newDecision(store, stopped, limit.head, limit.open);
		if (result !== "opened") return result;
		// The withdrawn one it replaces: marked, so the desk watcher never sends it.
		if (old !== undefined) {
			try {
				store.markDelivered([old]);
			} catch {
				// best effort
			}
		}
		return "opened";
	};

	/** Add a fresh desk decision for a blocked goal and store its id on the goal, in one write. */
	const newDecision = (
		store: DeskStore,
		stopped: ActiveGoal,
		head: string,
		open: readonly CriterionVerdict[],
		context = decisionContext(stopped, head, open),
	): "opened" | "lost" | { error: string } => {
		const goalId = stopped.id;
		const owner = stopped.ownerSession;
		if (goalId === undefined || !owner) return "lost";
		let decision: Decision | undefined;
		try {
			decision = store.openGoalDecision(goalId, owner, {
				question: decisionQuestion(stopped),
				options: [...DECISION_OPTIONS],
				context,
				workstream: stopped.workstream,
				source: `pi:${owner}`,
			});
		} catch (error) {
			return { error: errorText(error) };
		}
		if (!decision) return "lost";
		stopped.decisionId = decision.id;
		return "opened";
	};

	/**
	 * Close the desk decision of a goal that ends: withdraw it as the agent. One
	 * that is already resolved is marked delivered, so the desk watcher never
	 * sends it.
	 */
	const closeDecision = (ctx: ExtensionContext, store: DeskStore, id: number | undefined) => {
		if (id === undefined) return;
		try {
			store.withdrawDecision(id, "agent");
			return;
		} catch (error) {
			if (!(error instanceof DeskError)) {
				notify(ctx, `Goal store failed, desk decision #${id} may still be open: ${errorText(error)}`, "warning");
				return;
			}
		}
		try {
			store.markDelivered([id]);
		} catch (error) {
			notify(ctx, `Goal store failed on desk decision #${id}: ${errorText(error)}`, "warning");
		}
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
			closeDecision(ctx, store, held);
		}
		return "saved";
	};

	// The decision whose new budget could not be saved, so its notice comes once while the poll tries again.
	let continueFailedFor: number | undefined;

	// The poll of the desk decision that a stopped goal of this session waits on.
	let poll: ReturnType<typeof setInterval> | undefined;
	let pollCtx: ExtensionContext | undefined;
	let unregisterPoll: (() => void) | undefined;
	let polling = false;

	const waitsOnDecision = (candidate: ActiveGoal | null): candidate is ActiveGoal =>
		candidate !== null &&
		candidate.status === "blocked" &&
		candidate.decisionId !== undefined &&
		candidate.id !== undefined;

	const stopPoll = () => {
		if (poll) clearInterval(poll);
		poll = undefined;
		pollCtx = undefined;
		unregisterPoll?.();
		unregisterPoll = undefined;
	};

	/** Start the poll when the goal waits on a desk decision. One poll per session. */
	const watchDecision = (ctx: ExtensionContext) => {
		if (!waitsOnDecision(goal)) return;
		pollCtx = ctx;
		if (poll) return;
		poll = setInterval(() => {
			// A tick never throws out of the timer: the next one tries again.
			if (pollCtx) pollDecision(pollCtx).catch(() => {});
		}, DECISION_POLL_MS);
		poll.unref?.();
		unregisterPoll = onGoalStoreReset(stopPoll);
	};

	/**
	 * Read the desk decision of the stopped goal and act on the answer. A read
	 * error is silent: the next tick tries again. A user's answer waits out its
	 * undo window. The decision is marked delivered, so the desk watcher never
	 * sends it: before the goal changes, or for a new budget after its save.
	 */
	const pollDecision = async (ctx: ExtensionContext): Promise<void> => {
		const current = goal;
		if (!waitsOnDecision(current)) {
			stopPoll();
			return;
		}
		if (polling) return;
		polling = true;
		const started = epoch;
		try {
			let store: DeskStore;
			try {
				store = await goalStore();
			} catch {
				return;
			}
			if (epoch !== started || goal !== current || !waitsOnDecision(current)) return;
			actOnDecision(ctx, store, current);
		} finally {
			polling = false;
		}
	};

	/**
	 * Put a fresh desk decision in place of one that mono-goal does not act on.
	 * `context` is the old one when it can be trusted; else a new one is built.
	 * When the store refuses it, the goal waits on no decision: the poll stops,
	 * so the notice comes once.
	 */
	const replaceDecision = (
		ctx: ExtensionContext,
		store: DeskStore,
		current: ActiveGoal,
		id: number,
		what: string,
		context?: string,
	) => {
		const goalId = current.id;
		if (goalId === undefined) return;
		const head = stopHead(current.blockedReason);
		const open = stopVerdicts(current, []);
		const result = newDecision(store, current, head, open, context ?? decisionContext(current, head, open));
		if (result === "lost") {
			dropLost(ctx, current, movedMessage(current.workstream));
			return;
		}
		if (result !== "opened") {
			try {
				if (!store.saveCheck(goalId, current.ownerSession ?? "", [], { decisionId: null })) {
					dropLost(ctx, current, movedMessage(current.workstream));
					return;
				}
			} catch {
				// The next tick tries again.
				return;
			}
			delete current.decisionId;
			stopPoll();
			notify(
				ctx,
				`Goal stays blocked: desk decision #${id} ${what}. mono-goal could not open a new one: ${result.error}. Run /goal resume ${current.workstream} or set the goal again.`,
				"warning",
			);
			return;
		}
		notify(
			ctx,
			`Goal stays blocked: desk decision #${id} ${what}. Answer the new desk decision #${current.decisionId} with /desk.`,
			"warning",
		);
	};

	const actOnDecision = (ctx: ExtensionContext, store: DeskStore, current: ActiveGoal) => {
		const goalId = current.id;
		const id = current.decisionId;
		if (goalId === undefined || id === undefined) return;
		let row: Goal;
		try {
			row = store.getGoal(goalId);
		} catch (error) {
			if (isNotFound(error)) dropLost(ctx, current, endedMessage(current.workstream));
			return;
		}
		if (row.ownerSession !== current.ownerSession) {
			dropLost(ctx, current, movedMessage(current.workstream));
			return;
		}
		if (row.status === "achieved" || row.status === "cleared") {
			dropLost(ctx, current, endedMessage(current.workstream));
			return;
		}
		if (row.decisionId !== id) {
			current.decisionId = row.decisionId;
			return;
		}
		let decision: Decision | undefined;
		try {
			decision = store.getDecision(id);
		} catch (error) {
			if (!isNotFound(error)) return;
		}
		// A decision that changed after mono-goal opened it is not acted on: it is
		// withdrawn, or marked delivered, and a fresh one takes its place.
		if (decision && (decision.revisedAt !== undefined || !sameOptions(decision.options))) {
			try {
				if (decision.status === "open") store.withdrawDecision(id, "agent");
				else store.markDelivered([id]);
			} catch {
				// Answered meanwhile, or a store error: the next tick reads it again.
				return;
			}
			replaceDecision(
				ctx,
				store,
				current,
				id,
				"was changed after mono-goal opened it, so mono-goal does not act on it",
			);
			return;
		}
		if (decision?.status === "open") return;
		if (decision && isUndoable(decision, store.now())) return;
		// Only the user can give a goal a new budget, or end it: an answer that an agent recorded is not acted on.
		if (decision?.status === "decided" && decision.answeredBy !== "user") {
			try {
				store.markDelivered([id]);
			} catch {
				return;
			}
			// Not changed since mono-goal wrote it: the fresh decision keeps its context.
			replaceDecision(
				ctx,
				store,
				current,
				id,
				"was answered by an agent; only the user can answer a goal decision",
				decision.context,
			);
			return;
		}
		/** One owner-guarded write; a store error is silent, so the next tick tries again. */
		const save = (patch: GoalPatch): SaveResult => {
			try {
				if (store.saveCheck(goalId, current.ownerSession ?? "", [], patch)) return "saved";
			} catch {
				return "failed";
			}
			dropLost(ctx, current, movedMessage(current.workstream));
			return "lost";
		};
		const answer = decision?.status === "decided" ? (decision.answer ?? "").trim() : undefined;
		// A new budget closes the decision only after its save; any other answer is marked delivered first.
		if (answer !== DECISION_CONTINUE) {
			try {
				if (decision) store.markDelivered([id]);
			} catch {
				return;
			}
		}
		if (answer === undefined) {
			if (save({ decisionId: null }) !== "saved") return;
			delete current.decisionId;
			stopPoll();
			const what = decision ? "was withdrawn" : "is gone";
			notify(
				ctx,
				`Goal stays blocked: its desk decision #${id} ${what}. Run /goal resume ${current.workstream} or set the goal again.`,
				"warning",
			);
			return;
		}
		if (answer === DECISION_STOP) {
			if (save({ status: "cleared", decisionId: null }) !== "saved") return;
			goal = null;
			generation += 1;
			stopPoll();
			// The user ended the work of the stopped goal.
			withStore(ctx, store, (desk) => syncWorkstream(desk, current.workstream, "done"));
			notify(ctx, `Goal stopped by desk decision #${id}: ${current.title}`);
			return;
		}
		if (answer === DECISION_CONTINUE) {
			// A new budget: the counters that stop the loop start again, and the cost
			// limit counts from now. The continuation sent now is the first of it.
			const open = openVerdicts(current);
			const ids = open.map((verdict) => verdict.id);
			const attempts: Record<string, number> = {};
			for (const criterionId of ids) attempts[criterionId] = 1;
			const now = new Date().toISOString();
			const patch: GoalPatch = {
				continuations: 1,
				attempts,
				staleRuns: 0,
				lastFailed: null,
				costUsed: 0,
				costCheckedAt: now,
			};
			// The save comes first; a failed one leaves the goal blocked and the answer in place, so the next tick tries again.
			const saved = activate(ctx, store, current, patch, {
				failed: (reason) => {
					if (continueFailedFor === id) return undefined;
					continueFailedFor = id;
					return `Goal stays blocked, the goal store could not save the new budget of desk decision #${id}: ${reason}. mono-goal tries again.`;
				},
			});
			if (saved !== "saved") return;
			continueFailedFor = undefined;
			current.continuations = 1;
			current.attempts = attempts;
			current.staleRuns = 0;
			current.failing = undefined;
			current.costUsed = 0;
			current.costCheckedAt = now;
			stopPoll();
			generation += 1;
			queued.set(generation, { goal: current, ids });
			notify(ctx, `Goal continues with a new budget (desk decision #${id}): ${current.title}`);
			const shown = capOutputTails(open.map((verdict) => ({ ...verdict, reason: clampReason(verdict.reason) })));
			try {
				pi.sendMessage(
					{
						customType: GOAL_CONTINUE_MESSAGE_TYPE,
						content: `The user chose to continue the goal with a new budget.\n\n${continuePrompt(current, shown)}`,
						display: true,
						details: {
							goal: current.text,
							continuation: current.continuations,
							maxTurns: current.maxTurns,
							reason: `desk decision #${id}: ${DECISION_CONTINUE}`,
							verdicts: shown,
							generation,
						},
					},
					{ triggerTurn: true, deliverAs: "followUp" },
				);
			} catch (error) {
				queued.delete(generation);
				notify(
					ctx,
					`Goal is active again (desk decision #${id}), but mono-goal could not send the continuation: ${errorText(error)}. Run /goal resume ${current.workstream}, then send a prompt.`,
					"warning",
				);
			}
			return;
		}
		// "Change the criteria", or a typed answer: only a new /goal can change them.
		if (save({ decisionId: null }) !== "saved") return;
		delete current.decisionId;
		stopPoll();
		const quoted = answer === DECISION_CHANGE ? "" : `: "${clampReason(answer)}"`;
		notify(
			ctx,
			`Goal stays blocked: the user wants to change the criteria (desk decision #${id})${quoted}. Set the goal again with /goal and the new criteria.`,
		);
		pi.sendMessage(
			{
				customType: GOAL_DECISION_MESSAGE_TYPE,
				content: `The user answered the desk decision on the stopped goal "${clampReason(current.title)}": change the criteria${quoted}. The goal stays blocked. Help the user write new criteria; the user sets them with /goal.`,
				display: true,
				details: { decision: id },
			},
			{ triggerTurn: false },
		);
	};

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
			closeDecision(ctx, store, stored.decisionId);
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
		generation += 1;
		epoch += 1;
		queued.clear();
		runStart = undefined;
		cancelCheck();
		stopPoll();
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
		const sent = typeof details?.generation === "number" ? queued.get(details.generation) : undefined;
		if (typeof details?.generation === "number") queued.delete(details.generation);
		if (details?.generation === generation) return;
		// It never pushed the agent on: give its count and its attempts back to the
		// goal it was counted against, if that goal is still the current one.
		const sentFor = sent?.goal;
		if (sent && sentFor && sentFor === goal && sentFor.continuations > 0) {
			sentFor.continuations -= 1;
			for (const id of sent.ids) {
				if ((sentFor.attempts[id] ?? 0) > 0) sentFor.attempts[id] -= 1;
			}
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
			notify(ctx, `Goal restored: ${describeGoal(loaded)}`);
			// Its first tick acts on an answer given while the session did not run: no message is sent inside session_start.
			watchDecision(ctx);
		}
		if (others.length > 0) {
			const clears = loaded ? "; that clears the loaded goal" : "";
			notify(
				ctx,
				`This session also owns open goals that are not loaded, on workstreams: ${others.join(", ")}. Run /goal resume <workstream> to work on one of them${clears}.`,
			);
		}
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
				if (waitsOnDecision(goal)) await pollDecision(ctx).catch(() => {});
				notify(ctx, describeGoal(goal));
				return;
			}
			if (command.kind === "clear") {
				const cleared = goal;
				goal = null;
				generation += 1;
				cancelCheck();
				stopPoll();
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
				stopPoll();
				const failed = (message: string) => {
					notify(ctx, `Goal resume failed: ${message}`, "error");
					watchDecision(ctx);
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
					watchDecision(ctx);
					return;
				}
				if (accepted) resumed.acceptedCommands = accepted;
				if (judgeModel !== undefined) resumed.judgeModel = judgeModel;
				const replaced = goal;
				cancelCheck();
				generation += 1;
				goal = resumed;
				let note = "";
				if (replaced && (replaced.id === undefined || replaced.id !== resumed.id)) {
					const result = replaced.id === undefined ? "saved" : clearStored(ctx, store, replaced);
					if (result === "saved") {
						note = ` The previous goal of this session is cleared (workstream ${replaced.workstream}): ${replaced.title}`;
					}
				}
				notify(ctx, `Goal resumed: ${describeGoal(resumed)}${note}`);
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
			const configCost =
				config.maxCostUsd === undefined ? undefined : Math.min(config.maxCostUsd, LIMITS.maxCostUsd);
			const maxCostUsd = command.maxCostUsd ?? configCost;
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
						...(maxCostUsd === undefined ? {} : { maxCostUsd }),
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
			};
			if (maxCostUsd !== undefined) created.maxCostUsd = maxCostUsd;
			if (judgeModel !== undefined) created.judgeModel = judgeModel;
			goal = created;
			// A goal on the same workstream is cleared by createGoal; one on another workstream here.
			if (replaced && replaced.workstream.toLowerCase() !== workstream.toLowerCase()) {
				clearStored(ctx, store, replaced);
			} else if (replaced && store) {
				closeDecision(ctx, store, replaced.decisionId);
			}
			if (id !== undefined && store) {
				try {
					if (accepted) store.updateGoal(id, { acceptedCommands: accepted }, owner);
					syncWorkstream(store, workstream, "active", parsed.title);
				} catch (error) {
					notify(ctx, `Goal set, but a store write failed: ${errorText(error)}`, "warning");
				}
			}
			// A bad config value is no limit; the user is told, not left to guess.
			if (command.maxCostUsd === undefined && config.invalidMaxCostUsd !== undefined) {
				notify(
					ctx,
					`mono-goal config: maxCostUsd ${config.invalidMaxCostUsd} is not a number above 0, so no cost limit is set from the config.`,
					"warning",
				);
			}
			const label = maxTurns === 1 ? "continuation" : "continuations";
			const cost = maxCostUsd === undefined ? "no cost limit set" : `max cost ${formatUsd(maxCostUsd)}`;
			notify(ctx, `Goal set (max ${maxTurns} ${label}, ${cost}, workstream ${workstream}): ${parsed.title}`);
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
			const store = current.id !== undefined ? await storeForCheck(ctx) : undefined;
			if (current.id !== undefined && !store) return;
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
				goal = null;
				generation += 1;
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
					closeDecision(ctx, store, current.decisionId);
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
			queued.set(generation, { goal: current, ids: fixableIds });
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
			if (commands.length > 0) commandStatus(ctx, undefined);
			if (check === mine) check = undefined;
		}
	});
}
