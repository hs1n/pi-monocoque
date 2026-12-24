import { StringEnum } from "@earendil-works/pi-ai";
import { type Static, type TUnsafe, Type } from "typebox";

// pi-ai >= 1.6 types `StringEnum` as a pi-schema `Schema`, which TypeBox's `Static` cannot
// read, so the tool's `params` lost their literal unions. Wrapping it in `Type.Unsafe`
// keeps the same provider-safe JSON (`{ type: "string", enum: [...] }`) and restores the type.
function stringEnum<const T extends readonly string[]>(
	values: T,
	options?: Parameters<typeof StringEnum<T>>[1],
): TUnsafe<T[number]> {
	return Type.Unsafe<T[number]>(StringEnum(values, options));
}

// ---------------------------------------------------------------------------
// Tool / command identity — verbatim string boundaries.
// Tool name "todo" is the persistence key for branch replay (filtering
// `toolResult.toolName === "todo"`) AND the permissions entry at
// `templates/pi-permissions.jsonc:26`. DO NOT rename.
// ---------------------------------------------------------------------------

export const TOOL_NAME = "todo";
export const TOOL_LABEL = "Todo";
export const COMMAND_NAME = "todos";

/**
 * Custom session-entry type carrying the `details` snapshot of every
 * state-changing `todo` call — the replay source that survives calls made
 * through another tool (`ctx.executeTool`, e.g. Pi's codemode), whose results
 * never land on the branch as standalone `toolResult` messages. Persistence key
 * for branch replay, like `TOOL_NAME`. DO NOT rename.
 */
export const STATE_ENTRY_TYPE = "rpiv-todo-state";

// ---------------------------------------------------------------------------
// User-facing strings (kept stable for /todos UX parity).
// ---------------------------------------------------------------------------

export const ERR_REQUIRES_INTERACTIVE = "/todos requires interactive mode";
export const MSG_NO_TODOS = "No todos yet. Ask the agent to add some!";
export const MSG_NO_DECISIONS = "No todo is waiting for your decision.";
/** The `/todos` argument that walks the open decisions. */
export const TRIAGE_ARG = "triage";

// ---------------------------------------------------------------------------
// Public domain types
// ---------------------------------------------------------------------------

export type TaskStatus = "pending" | "in_progress" | "completed" | "deleted";

export type TaskAction = "create" | "update" | "list" | "get" | "delete" | "clear";

/**
 * A question only the user can answer. The task needs a human decision while
 * `answer` is absent; the agent may not complete it until then.
 */
export interface TaskDecision {
	question: string;
	/** Suggested answers, shown as choices by `/todos triage`. */
	options?: string[];
	/** The user's answer, recorded by `/todos triage` or by the agent quoting the user. */
	answer?: string;
}

export interface Task {
	id: number;
	subject: string;
	description?: string;
	activeForm?: string;
	status: TaskStatus;
	blockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
	decision?: TaskDecision;
}

/**
 * Persistence + replay snapshot. Every successful `todo` tool call returns this
 * shape under `details`; `state/replay.ts` reads the latest one from the branch
 * to reconstruct module state. Field order and field names are pinned by
 * cross-version replay compatibility.
 */
export interface TaskDetails {
	action: TaskAction;
	params: Record<string, unknown>;
	tasks: Task[];
	nextId: number;
	error?: string;
}

/**
 * Open-shape input bag the reducer accepts. Stays an interface so the index
 * signature (`[key: string]: unknown`) lets the runtime pass through TypeBox
 * `Static<typeof TodoParamsSchema>` without `as` casts.
 */
export interface TaskMutationParams {
	[key: string]: unknown;
	subject?: string;
	description?: string;
	activeForm?: string;
	status?: TaskStatus;
	blockedBy?: number[];
	addBlockedBy?: number[];
	removeBlockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
	decision?: string;
	decisionOptions?: string[];
	answer?: string;
	id?: number;
	includeDeleted?: boolean;
}

// ---------------------------------------------------------------------------
// TypeBox parameter schema — every `description` doubles as LLM-facing prompt
// copy. Field order and wording are pinned by registration tests.
// ---------------------------------------------------------------------------

export const TodoParamsSchema = Type.Object({
	action: stringEnum(["create", "update", "list", "get", "delete", "clear"] as const),
	subject: Type.Optional(Type.String({ description: "Task subject line (required for create)" })),
	description: Type.Optional(Type.String({ description: "Long-form task description" })),
	activeForm: Type.Optional(
		Type.String({
			description: "Present-continuous spinner label shown while status is in_progress (e.g. 'writing tests')",
		}),
	),
	status: Type.Optional(
		stringEnum(["pending", "in_progress", "completed", "deleted"] as const, {
			description:
				"Set this task's status (update): one of pending, in_progress, completed, deleted. When action is list, filters returned tasks by this status.",
		}),
	),
	blockedBy: Type.Optional(
		Type.Array(Type.Number(), {
			description: "Initial blockedBy ids (create only)",
		}),
	),
	addBlockedBy: Type.Optional(
		Type.Array(Type.Number(), {
			description: "Task ids to add to blockedBy (update only, additive merge)",
		}),
	),
	removeBlockedBy: Type.Optional(
		Type.Array(Type.Number(), {
			description: "Task ids to remove from blockedBy (update only, additive merge)",
		}),
	),
	owner: Type.Optional(Type.String({ description: "Agent/owner assigned to this task" })),
	metadata: Type.Optional(
		Type.Record(Type.String(), Type.Unknown(), {
			description: "Arbitrary metadata; pass null value for a key to delete that key on update",
		}),
	),
	decision: Type.Optional(
		Type.String({
			description:
				"A question only the user can decide (create/update). The task then shows a '!' and waits for the user's answer; it cannot be completed until answered. On update, a new question replaces the old one and clears its answer; an empty string removes the decision.",
		}),
	),
	decisionOptions: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"Suggested answers for the decision, shown to the user as choices (create/update, with a decision)",
		}),
	),
	answer: Type.Optional(
		Type.String({
			description:
				"Record the user's answer to this task's open decision (update only). Only pass what the user actually said; never decide for them.",
		}),
	),
	id: Type.Optional(
		Type.Number({
			description: "Task id (required for update, get, delete)",
		}),
	),
	includeDeleted: Type.Optional(
		Type.Boolean({
			description: "If true, list action returns deleted (tombstoned) tasks as well. Default: false.",
			default: false,
		}),
	),
});

export type TodoParams = Static<typeof TodoParamsSchema>;

const TaskOutputSchema = Type.Object({
	id: Type.Number(),
	subject: Type.String(),
	description: Type.Optional(Type.String()),
	activeForm: Type.Optional(Type.String()),
	status: stringEnum(["pending", "in_progress", "completed", "deleted"] as const),
	blockedBy: Type.Optional(Type.Array(Type.Number())),
	owner: Type.Optional(Type.String()),
	metadata: Type.Optional(Type.Record(Type.String(), Type.Any())),
	decision: Type.Optional(
		Type.Object({
			question: Type.String(),
			options: Type.Optional(Type.Array(Type.String())),
			answer: Type.Optional(Type.String()),
		}),
	),
});

export const TodoOutputSchema = Type.Object({
	action: stringEnum(["create", "update", "list", "get", "delete", "clear"] as const),
	params: Type.Record(Type.String(), Type.Any()),
	tasks: Type.Array(TaskOutputSchema),
	nextId: Type.Number(),
	error: Type.Optional(Type.String()),
});
