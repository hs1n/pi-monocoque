/**
 * The session reminder: a short, model-only note with the open todo list that
 * the extension adds at the start of each run, so the agent keeps the list as
 * its plan of record across prompts and after compaction. Pure: state in, text out.
 */

import { hasOpenDecision, selectVisibleTasks } from "../state/selectors.js";
import type { TaskState } from "../state/state.js";
import { sanitizeTerminalText } from "../tool/sanitize.js";
import type { Task } from "../tool/types.js";

/** The custom message type of the reminder. */
export const REMINDER_MESSAGE_TYPE = "rpiv-todo-reminder";

/** At most this many open tasks are listed; the rest are counted. */
export const REMINDER_MAX_TASKS = 20;

function reminderLine(t: Task): string {
	if (hasOpenDecision(t) && t.decision) {
		return `! #${t.id} ${sanitizeTerminalText(t.subject)} — waits for the user: ${sanitizeTerminalText(t.decision.question)}`;
	}
	const form = t.status === "in_progress" && t.activeForm ? ` (${sanitizeTerminalText(t.activeForm)})` : "";
	return `[${t.status}] #${t.id} ${sanitizeTerminalText(t.subject)}${form}`;
}

/**
 * The reminder text for `state`, or undefined when no task is pending or in
 * progress (a finished or empty list needs no reminder).
 */
export function formatSessionReminder(state: TaskState): string | undefined {
	const open = selectVisibleTasks(state).filter((t) => t.status === "pending" || t.status === "in_progress");
	if (open.length === 0) return undefined;
	const shown = open.slice(0, REMINDER_MAX_TASKS).map(reminderLine);
	if (open.length > shown.length) shown.push(`… and ${open.length - shown.length} more (todo list)`);
	const lines = [
		"Open todos in this session. Keep the list current with the `todo` tool: mark a task in_progress before you work on it and completed as soon as it is done, and update every task you touched before your final reply.",
		...shown,
	];
	if (open.some(hasOpenDecision)) {
		lines.push(
			"Tasks marked ! wait for the user's decision: do not decide them yourself and do not complete them; go on with the tasks that do not depend on them.",
		);
	}
	return lines.join("\n");
}
