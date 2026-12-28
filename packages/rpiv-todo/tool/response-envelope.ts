import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { TaskState } from "../state/state.js";

type StructuredContent = NonNullable<AgentToolResult<unknown>["structuredContent"]>;

function toStructuredContent(details: TaskDetails): StructuredContent {
	return JSON.parse(JSON.stringify(details)) as StructuredContent;
}

import { hasOpenDecision } from "../state/selectors.js";
import type { Op } from "../state/state-reducer.js";
import { deriveBlocks } from "../state/task-graph.js";
import { sanitizeTerminalText } from "./sanitize.js";
import type { Task, TaskAction, TaskDetails, TaskMutationParams } from "./types.js";

/**
 * Format a single task as a `[status] #id subject [(activeForm)] [⛓ #dep,…]`
 * line. Used by the `list` content branch only — the overlay and `/todos`
 * formatting paths use `view/format.ts` for richer presentations.
 */
function formatListLine(t: Task): string {
	const block = t.blockedBy?.length ? ` ⛓ ${t.blockedBy.map((id) => `#${id}`).join(",")}` : "";
	const form = t.status === "in_progress" && t.activeForm ? ` (${sanitizeTerminalText(t.activeForm)})` : "";
	return `[${t.status}] #${t.id} ${sanitizeTerminalText(t.subject)}${form}${block}${decisionSuffix(t)}`;
}

/** ` ! needs user decision: …` while open, ` (decided: …)` once answered, else empty. */
function decisionSuffix(t: Task): string {
	if (!t.decision) return "";
	if (hasOpenDecision(t)) return ` ! needs user decision: ${sanitizeTerminalText(t.decision.question)}`;
	return ` (decided: ${sanitizeTerminalText(t.decision.answer ?? "")})`;
}

/**
 * Multi-line presentation for the `get` action. Order of rows is pinned by
 * pre-refactor `todo.ts:354-376` — description, activeForm, blockedBy, blocks,
 * owner — so envelope-level snapshot tests stay byte-equivalent.
 */
function formatGetLines(task: Task, state: TaskState): string {
	const blocks = deriveBlocks(state.tasks).get(task.id) ?? [];
	const lines = [`#${task.id} [${task.status}] ${sanitizeTerminalText(task.subject)}`];
	if (task.description) lines.push(`  description: ${sanitizeTerminalText(task.description)}`);
	if (task.activeForm) lines.push(`  activeForm: ${sanitizeTerminalText(task.activeForm)}`);
	if (task.blockedBy?.length) {
		lines.push(`  blockedBy: ${task.blockedBy.map((id) => `#${id}`).join(", ")}`);
	}
	if (blocks.length) {
		lines.push(`  blocks: ${blocks.map((id) => `#${id}`).join(", ")}`);
	}
	if (task.owner) lines.push(`  owner: ${sanitizeTerminalText(task.owner)}`);
	if (task.decision) {
		lines.push(`  decision: ${sanitizeTerminalText(task.decision.question)}`);
		if (task.decision.options?.length) {
			lines.push(`  options: ${task.decision.options.map(sanitizeTerminalText).join(" | ")}`);
		}
		lines.push(
			task.decision.answer === undefined
				? "  answer: (waiting for the user — do not decide it yourself)"
				: `  answer: ${sanitizeTerminalText(task.decision.answer)}`,
		);
	}
	return lines.join("\n");
}

/**
 * Pure formatter: `(op, state) → string`. Closed switch on `op.kind` —
 * adding a new `Op` variant fails to compile here until a branch is added.
 * The strings on each branch are byte-equivalent to pre-refactor `todo.ts`
 * reducer output.
 */
export function formatContent(op: Op, state: TaskState): string {
	switch (op.kind) {
		case "create": {
			const t = state.tasks.find((x) => x.id === op.taskId);
			// Defensive — `op.taskId` always resolves on success path.
			if (!t) return `Created #${op.taskId}`;
			const waits = hasOpenDecision(t) ? ", needs user decision" : "";
			return `Created #${t.id}: ${sanitizeTerminalText(t.subject)} (pending${waits})`;
		}
		case "update": {
			if (!op.changed) {
				return `No change: #${op.id} already matches the requested values (status: ${op.toStatus})`;
			}
			const transition = op.fromStatus !== op.toStatus ? ` (${op.fromStatus} → ${op.toStatus})` : "";
			const t = state.tasks.find((x) => x.id === op.id);
			const waits = t && hasOpenDecision(t) ? " — waits for the user's decision" : "";
			return `Updated #${op.id}${transition}${waits}`;
		}
		case "delete":
			return `Deleted #${op.id}: ${sanitizeTerminalText(op.subject)}`;
		case "clear":
			return `Cleared ${op.count} tasks`;
		case "list": {
			let view = state.tasks;
			// Asking for deleted tasks by status shows them without includeDeleted.
			if (!op.includeDeleted && op.statusFilter !== "deleted") view = view.filter((t) => t.status !== "deleted");
			if (op.statusFilter) view = view.filter((t) => t.status === op.statusFilter);
			return view.length === 0 ? "No tasks" : view.map(formatListLine).join("\n");
		}
		case "get":
			return formatGetLines(op.task, state);
		case "error":
			return `Error: ${op.message}`;
	}
}

/**
 * Build the LLM-facing tool envelope after the store has committed the
 * reducer's new state. `details` is the persistence + replay snapshot —
 * `state/replay.ts` consumes this exact shape on session lifecycle events.
 *
 * Mirrors `packages/rpiv-ask-user-question/tool/response-envelope.ts:13-47`.
 */
export function buildToolResult(
	action: TaskAction,
	params: TaskMutationParams,
	state: TaskState,
	op: Op,
): AgentToolResult<TaskDetails> {
	const text = formatContent(op, state);
	const details: TaskDetails = {
		action,
		params: params as Record<string, unknown>,
		tasks: state.tasks,
		nextId: state.nextId,
		...(op.kind === "error" ? { error: op.message } : {}),
	};
	const result: AgentToolResult<TaskDetails> = {
		content: [{ type: "text", text }],
		details,
		structuredContent: toStructuredContent(details),
	};
	// Success envelopes stay byte-identical; only an error op marks the result as an error.
	if (op.kind === "error") result.isError = true;
	return result;
}
