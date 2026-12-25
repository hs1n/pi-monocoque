import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { hasOpenDecision, selectTaskSubjectById } from "../state/selectors.js";
import type { TaskState } from "../state/state.js";
import { sanitizeTerminalText } from "../tool/sanitize.js";
import type { Task, TaskAction, TaskDetails, TaskMutationParams, TaskStatus } from "../tool/types.js";

// ---------------------------------------------------------------------------
// Status presentation tables — the single source of truth for label/glyph/color.
// ---------------------------------------------------------------------------

const STATUS_LABEL: Record<TaskStatus, string> = {
	pending: "pending",
	in_progress: "in progress",
	completed: "completed",
	deleted: "deleted",
};

/** The user-visible word for a status: the overlay, the /todos header and the tool rows all use it. */
export function formatStatusLabel(status: TaskStatus): string {
	return STATUS_LABEL[status];
}

export const STATUS_GLYPH: Record<TaskStatus, string> = {
	pending: "○",
	in_progress: "▸",
	completed: "●",
	deleted: "⊘",
};

/**
 * Color palette for the renderResult status echo. `deleted` uses `muted` so a
 * successful delete is visually distinct from the error branch (which uses
 * `error` + `✗`)..
 */
export const STATUS_COLOR: Record<TaskStatus, "dim" | "warning" | "success" | "muted"> = {
	pending: "dim",
	in_progress: "warning",
	completed: "success",
	deleted: "muted",
};

/**
 * Per-action prefix glyph for renderCall. `+` create, `→` update, `×` delete,
 * `›` get, `☰` list, `∅` clear..
 */
export const ACTION_GLYPH: Record<TaskAction, string> = {
	create: "+",
	update: "→",
	delete: "×",
	get: "›",
	list: "☰",
	clear: "∅",
};

/**
 * Glyph for the persistent overlay's per-task row. Differs from `STATUS_GLYPH`
 * for `completed` (`✓` vs `●`) and `deleted` (`✗` vs `⊘`) because the
 * overlay caller never renders a `deleted` row but uses `✗` in its
 * error-toned palette..
 */
export function overlayStatusGlyph(status: TaskStatus, theme: Theme): string {
	switch (status) {
		case "pending":
			return theme.fg("dim", "○");
		case "in_progress":
			return theme.fg("warning", "▸");
		case "completed":
			return theme.fg("success", "✓");
		case "deleted":
			return theme.fg("error", "✗");
	}
}

/** The glyph of a task that waits for the user's decision, in every surface. */
export const DECISION_GLYPH = "!";

/**
 * Format a single task row for the persistent overlay. The subject color
 * reflects task state while IDs and supporting metadata stay visually quiet.
 */
export function formatOverlayTaskLine(t: Task, theme: Theme, showId: boolean): string {
	const waits = t.status !== "completed" && t.status !== "deleted" && hasOpenDecision(t);
	const glyph = waits ? theme.fg("warning", theme.bold(DECISION_GLYPH)) : overlayStatusGlyph(t.status, theme);
	const subjectColor = waits
		? "warning"
		: t.status === "in_progress"
			? "accent"
			: t.status === "completed" || t.status === "deleted"
				? "muted"
				: "text";
	let subject = theme.fg(subjectColor, sanitizeTerminalText(t.subject));
	if (t.status === "completed" || t.status === "deleted") {
		subject = theme.strikethrough(subject);
	}
	let line = `${glyph}`;
	if (showId) line += ` ${theme.fg("dim", `#${t.id}`)}`;
	line += ` ${subject}`;
	if (t.status === "in_progress" && t.activeForm) {
		line += ` ${theme.fg("muted", `(${sanitizeTerminalText(t.activeForm)})`)}`;
	}
	if (t.blockedBy && t.blockedBy.length > 0) {
		line += ` ${theme.fg("muted", `⛓ ${t.blockedBy.map((id) => `#${id}`).join(",")}`)}`;
	}
	if (waits && t.decision) {
		line += ` ${theme.fg("muted", `— ${sanitizeTerminalText(t.decision.question)}`)}`;
	} else if (t.status !== "completed" && t.status !== "deleted" && t.decision?.answer !== undefined) {
		line += ` ${theme.fg("muted", `→ ${sanitizeTerminalText(t.decision.answer)}`)}`;
	}
	return line;
}

/**
 * Format a single task line for the `/todos` slash command (no glyph color,
 * indented bullet prefix). Pre-refactor `todo.ts:670-674`.
 */
export function formatCommandTaskLine(t: Task, glyph: string): string {
	const form = t.status === "in_progress" && t.activeForm ? ` (${sanitizeTerminalText(t.activeForm)})` : "";
	const block = t.blockedBy?.length ? `    ⛓ ${t.blockedBy.map((id) => `#${id}`).join(",")}` : "";
	const answer = t.decision?.answer !== undefined ? `    → ${sanitizeTerminalText(t.decision.answer)}` : "";
	return `  ${glyph} #${t.id} ${sanitizeTerminalText(t.subject)}${form}${block}${answer}`;
}

/**
 * The `/todos` lines of a task that waits for the user: the task row with the
 * `!` glyph, then the question and its suggested answers, indented.
 */
export function formatCommandDecisionLines(t: Task): string[] {
	const lines = [`  ${DECISION_GLYPH} #${t.id} ${sanitizeTerminalText(t.subject)}`];
	if (t.decision) {
		lines.push(`      ? ${sanitizeTerminalText(t.decision.question)}`);
		if (t.decision.options?.length) {
			lines.push(`      options: ${t.decision.options.map(sanitizeTerminalText).join(" | ")}`);
		}
	}
	return lines;
}

// ---------------------------------------------------------------------------
// Tool render hooks — wrapped so `todo.ts` becomes a thin call-site.
// ---------------------------------------------------------------------------

/**
 * `renderCall` body. Receives the parsed args, the theme, and the live
 * `TaskState` (resolved by the caller via `getState()`). Returns a `Text`
 * node identical to pre-refactor `todo.ts:507-525`.
 */
export function renderTodoCall(
	args: TaskMutationParams & { action: TaskAction },
	theme: Theme,
	state: TaskState,
	snapshotSubject?: string,
): Text {
	const glyph = ACTION_GLYPH[args.action] ?? args.action;
	let text = theme.fg("toolTitle", theme.bold("todo ")) + theme.fg("muted", glyph);

	if (args.action === "create" && args.subject) {
		text += ` ${theme.fg("dim", sanitizeTerminalText(args.subject))}`;
		if (args.decision?.trim()) text += ` ${theme.fg("warning", DECISION_GLYPH)}`;
	} else if (
		(args.action === "update" || args.action === "get" || args.action === "delete") &&
		args.id !== undefined
	) {
		// The subject at the time of the call, when its result is known: ids restart
		// after `clear` and a task can be renamed, so the live state can name another task.
		const subject = snapshotSubject ?? selectTaskSubjectById(state, args.id);
		text += ` ${theme.fg("accent", subject ? sanitizeTerminalText(subject) : `#${args.id}`)}`;
	} else if (args.action === "list" && args.status) {
		text += ` ${theme.fg("muted", formatStatusLabel(args.status))}`;
	}
	return new Text(text, 0, 0);
}

/** Row state Pi keeps per tool call, shared by its call and result renders. */
export interface TodoRowState {
	subject?: string;
}

/**
 * Remember, in the row state, the subject the call's own result recorded for
 * its task, and redraw the row when it differs from what the call line shows.
 */
export function rememberCallSubject(
	details: unknown,
	row: TodoRowState | undefined,
	invalidate: (() => void) | undefined,
): void {
	if (!row || typeof row !== "object") return;
	const d = details as Partial<TaskDetails> | undefined;
	const id = d?.params?.id;
	if (typeof id !== "number" || !Array.isArray(d?.tasks)) return;
	const subject = d.tasks.find((t) => t.id === id)?.subject;
	if (subject === undefined || row.subject === subject) return;
	row.subject = subject;
	invalidate?.();
}

/**
 * `renderResult` body. Inspects `details` to pick the per-action status echo
 * (only `create`/`update`/`delete` advertise a status; `list`/`get`/`clear`
 * fall back to plain `✓`). Identical visual output to pre-refactor
 * `todo.ts:533-565`.
 */
export function renderTodoResult(
	result: { details?: unknown; isError?: boolean },
	theme: Theme,
	contextIsError = false,
): Text {
	const details = result.details as TaskDetails | undefined;
	if (details?.error) {
		return new Text(theme.fg("error", `✗ ${details.error}`), 0, 0);
	}
	if (result.isError === true || contextIsError) {
		return new Text(theme.fg("error", "✗"), 0, 0);
	}
	let status: TaskStatus | undefined;
	if (details) {
		const params = details.params as TaskMutationParams;
		switch (details.action) {
			case "create":
				status = details.tasks[details.tasks.length - 1]?.status;
				break;
			case "update":
				status = params.status ?? details.tasks.find((t) => t.id === params.id)?.status;
				break;
			case "delete":
				status = details.tasks.find((t) => t.id === params.id)?.status;
				break;
			case "list":
			case "get":
			case "clear":
				break;
		}
	}
	if (status) {
		const params = details?.params as TaskMutationParams | undefined;
		const target =
			details?.action === "create"
				? details.tasks[details.tasks.length - 1]
				: details?.action === "update"
					? details.tasks.find((t) => t.id === params?.id)
					: undefined;
		const label = theme.fg(STATUS_COLOR[status], `${STATUS_GLYPH[status]} ${formatStatusLabel(status)}`);
		if (target && status !== "completed" && status !== "deleted" && hasOpenDecision(target)) {
			return new Text(`${label} ${theme.fg("warning", `${DECISION_GLYPH} needs your decision`)}`, 0, 0);
		}
		if (target?.decision?.answer !== undefined && params?.answer !== undefined) {
			return new Text(`${label} ${theme.fg("success", "decided")}`, 0, 0);
		}
		return new Text(label, 0, 0);
	}
	return new Text(theme.fg("success", "✓"), 0, 0);
}
