/**
 * todo tool + /todos command — thin registration shell.
 *
 * Tool/command identity, schema, types, reducer, store, replay, response
 * envelope, selectors, and view formatters live in the layered modules under
 * `tool/`, `state/`, and `view/`. This file is the package-root registration
 * surface — it mirrors `packages/rpiv-ask-user-question/ask-user-question.ts`
 * which keeps the tool registration at the package root.
 *
 * Public re-exports below preserve the package-root import surface so that
 * `index.ts`, `todo-overlay.ts`, and the global `test/setup.ts` `beforeEach`
 * continue to import from `./todo.js`.
 */

import type { AgentToolResult, ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { turnScheduler } from "@hs1n/mono-turn-kit";
import { loadConfig, validateGuidanceFields } from "./config.js";
import {
	hasOpenDecision,
	selectOpenDecisions,
	selectTasksByStatus,
	selectTodoCounts,
	selectVisibleTasks,
} from "./state/selectors.js";
import { applyTaskMutation, changesState } from "./state/state-reducer.js";
import { commitState, getRenderState, getState, sid } from "./state/store.js";
import { buildToolResult } from "./tool/response-envelope.js";
import { sanitizeTerminalText } from "./tool/sanitize.js";
import {
	COMMAND_NAME,
	ERR_REQUIRES_INTERACTIVE,
	MSG_NO_DECISIONS,
	MSG_NO_TODOS,
	STATE_ENTRY_TYPE,
	type Task,
	type TaskDetails,
	type TaskMutationParams,
	TOOL_LABEL,
	TOOL_NAME,
	TodoOutputSchema,
	TodoParamsSchema,
	TRIAGE_ARG,
} from "./tool/types.js";
import {
	DECISION_GLYPH,
	formatCommandDecisionLines,
	formatCommandTaskLine,
	formatStatusLabel,
	rememberCallSubject,
	renderTodoCall,
	renderTodoResult,
	type TodoRowState,
} from "./view/format.js";

// /todos section headers.
const SECTION_DECISIONS = `── ${DECISION_GLYPH} Needs your decision ──`;
const HINT_TRIAGE = `Run /todos ${TRIAGE_ARG} to answer.`;
const SECTION_PENDING = "── Pending ──";
const SECTION_IN_PROGRESS = "── In Progress ──";
const SECTION_COMPLETED = "── Completed ──";

// ---------------------------------------------------------------------------
// Public re-exports — existing consumers (overlay, tests, index.ts) keep
// importing from `./todo.js`. New code may opt into deeper imports.
// ---------------------------------------------------------------------------

export { isTransitionValid } from "./state/invariants.js";
export { applyTaskMutation } from "./state/state-reducer.js";
export { __resetState, getNextId, getTodos, setActiveRenderSession, sid } from "./state/store.js";
export { deriveBlocks, detectCycle } from "./state/task-graph.js";
export type { Task, TaskAction, TaskDetails, TaskStatus } from "./tool/types.js";
export { TOOL_NAME } from "./tool/types.js";

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export const DEFAULT_TOOL_DESCRIPTION =
	"Manage a task list for tracking multi-step progress. Actions: create (new task), update (change status/fields/dependencies), list (all tasks, optionally filtered by status), get (single task details), delete (tombstone), clear (reset all). Status: pending → in_progress → completed, plus deleted tombstone. A task can carry a decision: a question only the user can answer, marked '!' until the user answers it. Use this to plan and track multi-step work like research, design, and implementation.";

export const DEFAULT_PROMPT_SNIPPET = "Manage a task list to track multi-step progress";
export const DEFAULT_PROMPT_GUIDELINES: string[] = [
	"Treat the todo list as the plan of record for the session. Use `todo` for any work with more than one step, when the user gives you a list of tasks, or immediately after receiving new instructions to capture requirements — create the tasks before you start, not after. Skip it only for a single trivial task or a purely conversational request.",
	"Keep the list true at every point: before your final reply in a run, update every task you touched (completed, back to pending, or a new task for what is left) so the list never claims work that is not done.",
	"When a task needs a choice only the user can make (a product decision, a trade-off, a missing credential or permission), set `decision` to the question (and `decisionOptions` to the likely answers) instead of guessing. The task shows a '!' and the user answers it with /todos triage; keep working on tasks that do not depend on it. If nothing can move until the user answers, ask them directly instead (for example with `ask_user_question`). Record an answer the user gives in chat with update `answer`. Never answer a decision yourself, and do not complete a task while its decision is open.",
	"When starting a task from the todo list, mark it in_progress BEFORE beginning work. Mark it completed IMMEDIATELY when done — never batch completions. Exactly one task in_progress at a time.",
	"Never mark a task completed if tests are failing, the implementation is partial, or you hit unresolved errors — keep it in_progress and create a new task for the blocker instead.",
	"Task status is a 4-state machine: pending → in_progress → completed, plus deleted as a tombstone. Pass activeForm (present-continuous label, e.g. 'researching existing tool') when marking in_progress.",
	'To change a task\'s status, call update with the task id and the target status, e.g. {"action":"update","id":3,"status":"completed"} or {"action":"update","id":3,"status":"in_progress","activeForm":"writing tests"}. status is the field that changes the task; an update without a mutable field (status or another) is rejected.',
	"Use blockedBy to express dependencies (A is blocked by B). On create, pass blockedBy as the initial set. On update, use addBlockedBy / removeBlockedBy (additive merge — do not resend the full array). Cycles are rejected.",
	"list hides tombstoned (deleted) tasks by default; pass includeDeleted:true to see them. Pass status to filter by a single status.",
	"Subject must be short and imperative (e.g. 'Research existing tool'); description is for long-form detail. activeForm is a present-continuous label shown while in_progress.",
];

export function registerTodoTool(pi: ExtensionAPI): void {
	const guidance = validateGuidanceFields(loadConfig().guidance);
	pi.registerTool<typeof TodoParamsSchema, TaskDetails>({
		name: TOOL_NAME,
		label: TOOL_LABEL,
		description: guidance.description ?? DEFAULT_TOOL_DESCRIPTION,
		promptSnippet: guidance.promptSnippet ?? DEFAULT_PROMPT_SNIPPET,
		promptGuidelines: guidance.promptGuidelines ?? DEFAULT_PROMPT_GUIDELINES,
		annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		outputSchema: TodoOutputSchema,
		parameters: TodoParamsSchema,

		// _signal and _onUpdate are ignored on purpose: the reducer is synchronous
		// and finishes within the same tick.
		async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<TaskDetails>> {
			const result = applyTaskMutation(getState(sid(ctx)), params.action, params as TaskMutationParams);
			commitState(sid(ctx), result.state);
			const toolResult = buildToolResult(params.action, params as TaskMutationParams, result.state, result.op);
			// Persist the snapshot as a custom entry on the calling session's branch, however the
			// tool was reached: a call made through another tool (`ctx.executeTool`, e.g. codemode)
			// never lands as a standalone `toolResult`, so its `details` alone would not survive
			// replay. Pi's own codemode persists its `store()` the same way.
			if (changesState(result.op)) pi.appendEntry(STATE_ENTRY_TYPE, toolResult.details);
			return toolResult;
		},

		// renderCall reflects the FOREGROUND slot, not the calling session's. Pi's
		// `ToolRenderContext` carries no session identity (no sessionManager/sessionId),
		// so this ctx-less hook cannot re-key by caller. For the foreground session's
		// own transcript that is exactly right. A detached/child call rendered in the
		// lane-transcript viewer whose task lives only in the child's slot misses the
		// foreground lookup and falls back to `#<id>` (see renderTodoCall). That is the
		// safe outcome: per-session ids restart at 1, so searching sibling slots could
		// surface the WRONG subject — the `#<id>` fallback is intentional, not a gap.
		renderCall(args, theme, context) {
			const row = context?.state as TodoRowState | undefined;
			return renderTodoCall(args as never, theme, getRenderState(), row?.subject);
		},

		renderResult(result, _opts, theme, context) {
			rememberCallSubject(result.details, context?.state as TodoRowState | undefined, context?.invalidate);
			return renderTodoResult(result, theme, context?.isError === true);
		},
	});
}

// ---------------------------------------------------------------------------
// /todos slash command
// ---------------------------------------------------------------------------

/** The custom message that hands the user's triage answers to the agent. */
export const TRIAGE_MESSAGE_TYPE = "rpiv-todo-triage";
/** Triage choices added after a decision's own options. */
export const TRIAGE_TYPE_ANSWER = "✎ Type my own answer…";
export const TRIAGE_SKIP = "↷ Skip for now";

/** Each triage gets its own request key, so a second triage does not replace the answers of the first. */
let triageSeq = 0;

interface TriageAnswer {
	id: number;
	subject: string;
	question: string;
	answer: string;
}

/** The message that resumes the agent with the answers the user gave in triage. */
export function triageMessage(answers: readonly TriageAnswer[]): string {
	const clean = sanitizeTerminalText;
	const lines = answers.map((a) => `- #${a.id} ${clean(a.subject)} — ${clean(a.question)} → ${clean(a.answer)}`);
	return `The user answered open todo decisions:\n${lines.join("\n")}\nContinue the affected tasks with these answers.`;
}

/**
 * `/todos triage`: walk the open decisions one at a time. Each shows the task and its
 * question with the suggested answers, a free-text choice and a skip; Esc stops the
 * walk. Every answer goes through the reducer and is persisted as a state entry, so
 * replay sees it; when at least one was given, the agent gets them in one message that
 * starts a turn (or follows the running one).
 */
async function triageDecisions(pi: ExtensionAPI, ctx: ExtensionCommandContext, onChange: () => Promise<void>) {
	const id = sid(ctx);
	const open = selectOpenDecisions(getState(id));
	if (open.length === 0) {
		ctx.ui.notify(MSG_NO_DECISIONS, "info");
		return;
	}
	const answers: TriageAnswer[] = [];
	for (const [index, queued] of open.entries()) {
		const title = `${DECISION_GLYPH} Decision ${index + 1}/${open.length} · #${queued.id} ${sanitizeTerminalText(queued.subject)}\n${sanitizeTerminalText(queued.decision?.question ?? "")}`;
		// Options are model-written text shown in the terminal, so they are sanitized like the title.
		const options = (queued.decision?.options ?? []).map(sanitizeTerminalText).filter((o) => o.trim() !== "");
		const choice = await ctx.ui.select(title, [...options, TRIAGE_TYPE_ANSWER, TRIAGE_SKIP]);
		if (choice === undefined) break;
		if (choice === TRIAGE_SKIP) continue;
		const answer = choice === TRIAGE_TYPE_ANSWER ? (await ctx.ui.input(title, "Your answer"))?.trim() : choice;
		if (!answer) continue;
		// The agent may have changed the task while the dialog was open: record the
		// answer only to the question that was shown, never to one asked since.
		const task: Task | undefined = getState(id).tasks.find((t) => t.id === queued.id);
		const unchanged =
			task !== undefined &&
			task.status !== "deleted" &&
			task.decision !== undefined &&
			hasOpenDecision(task) &&
			task.decision.question === queued.decision?.question &&
			(choice === TRIAGE_TYPE_ANSWER || (task.decision.options ?? []).map(sanitizeTerminalText).includes(choice));
		if (!task?.decision || !unchanged) {
			ctx.ui.notify(`#${queued.id} changed while the question was open; your answer was not recorded.`, "warning");
			continue;
		}
		const params = { action: "update", id: task.id, answer, source: TRIAGE_ARG } as const;
		const result = applyTaskMutation(getState(id), "update", params);
		if (result.op.kind === "error") {
			ctx.ui.notify(`#${task.id}: ${result.op.message}`, "error");
			continue;
		}
		commitState(id, result.state);
		pi.appendEntry(STATE_ENTRY_TYPE, buildToolResult("update", params, result.state, result.op).details);
		answers.push({ id: task.id, subject: task.subject, question: task.decision.question, answer });
	}
	if (answers.length === 0) return;
	await onChange();
	ctx.ui.notify(`Answered ${answers.length} of ${open.length} decision${open.length === 1 ? "" : "s"}.`, "info");
	// The turn scheduler sends it when the session is idle and no message is pending.
	turnScheduler(pi, ctx).request({
		source: "todo",
		// The time keeps the key unique after a /reload, which starts the count again.
		key: `triage-${Date.now()}-${++triageSeq}`,
		message: {
			customType: TRIAGE_MESSAGE_TYPE,
			content: triageMessage(answers),
			display: true,
			details: { answers },
		},
		deliverAs: "followUp",
	});
}

/** `/todos`: the list grouped by status, with tasks that wait for the user first. */
function showTodos(ctx: ExtensionCommandContext): void {
	const state = getState(sid(ctx));
	const visible = selectVisibleTasks(state);
	if (visible.length === 0) {
		ctx.ui.notify(MSG_NO_TODOS, "info");
		return;
	}
	const decisions = selectOpenDecisions(state);
	const waiting = new Set(decisions.map((t) => t.id));
	const groups = selectTasksByStatus(state);
	const counts = selectTodoCounts(state);

	// A task that waits for the user is counted once, under "to decide", like its section.
	const pending = groups.pending.filter((t) => !waiting.has(t.id));
	const inProgress = groups.inProgress.filter((t) => !waiting.has(t.id));
	const header: string[] = [];
	if (decisions.length > 0) header.push(`${DECISION_GLYPH} ${decisions.length} to decide`);
	if (counts.completed > 0) header.push(`${counts.completed}/${counts.total} ${formatStatusLabel("completed")}`);
	if (inProgress.length > 0) header.push(`${inProgress.length} ${formatStatusLabel("in_progress")}`);
	if (pending.length > 0) header.push(`${pending.length} ${formatStatusLabel("pending")}`);

	const lines: string[] = [header.join(" · ")];
	if (decisions.length > 0) {
		lines.push(SECTION_DECISIONS);
		for (const task of decisions) lines.push(...formatCommandDecisionLines(task));
	}
	if (pending.length > 0) {
		lines.push(SECTION_PENDING);
		for (const task of pending) lines.push(formatCommandTaskLine(task, "○"));
	}
	if (inProgress.length > 0) {
		lines.push(SECTION_IN_PROGRESS);
		for (const task of inProgress) lines.push(formatCommandTaskLine(task, "▸"));
	}
	if (groups.completed.length > 0) {
		lines.push(SECTION_COMPLETED);
		for (const task of groups.completed) lines.push(formatCommandTaskLine(task, "✓"));
	}
	if (decisions.length > 0) lines.push(HINT_TRIAGE);

	ctx.ui.notify(lines.join("\n"), "info");
}

/**
 * Register `/todos` (the list) and `/todos triage` (answer open decisions).
 * `onChange` refreshes the overlay after triage changed the state.
 */
export function registerTodosCommand(pi: ExtensionAPI, onChange: () => Promise<void> = async () => {}): void {
	pi.registerCommand(COMMAND_NAME, {
		description: `Show all todos grouped by status; \`/todos ${TRIAGE_ARG}\` answers the ones that need your decision`,
		getArgumentCompletions: (prefix) =>
			TRIAGE_ARG.startsWith(prefix.trim().toLowerCase())
				? [{ value: TRIAGE_ARG, label: TRIAGE_ARG, description: "Answer the todos that need your decision" }]
				: null,
		handler: async (args, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui.notify(ERR_REQUIRES_INTERACTIVE, "error");
				return;
			}
			if (args.trim().toLowerCase() === TRIAGE_ARG) await triageDecisions(pi, ctx, onChange);
			else showTodos(ctx);
		},
	});
}
