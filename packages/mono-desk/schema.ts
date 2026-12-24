import { StringEnum } from "@earendil-works/pi-ai";
import { type Static, type TUnsafe, Type } from "typebox";

// pi-ai >= 1.6 types `StringEnum` as a pi-schema `Schema`, which TypeBox's `Static` cannot read.
// Wrapping it in `Type.Unsafe` keeps the provider-safe JSON and restores the literal union.
function stringEnum<const T extends readonly string[]>(values: T, description: string): TUnsafe<T[number]> {
	return Type.Unsafe<T[number]>(StringEnum(values, { description }));
}

export const TOOL_NAME = "desk";
export const TOOL_LABEL = "Desk";
/** Custom message type of the follow-up sent when the user answers on the desk. */
export const ANSWER_MESSAGE_TYPE = "mono-desk-answer";

export const DESK_ACTIONS = ["ask", "answer", "withdraw", "get", "list", "track"] as const;
export type DeskAction = (typeof DESK_ACTIONS)[number];

export const DeskParamsSchema = Type.Object({
	action: stringEnum(
		DESK_ACTIONS,
		"ask: raise a decision for the user. answer: record what the user told you in this conversation. " +
			"withdraw: resolve a decision this session raised, without an answer, when it is no longer needed. get: one decision by id. " +
			"list: open decisions and live workstreams. track: create or update a workstream.",
	),
	question: Type.Optional(Type.String({ description: "ask: the question, answerable without reading this session." })),
	options: Type.Optional(Type.Array(Type.String(), { description: "ask: suggested answers, shown as choices." })),
	context: Type.Optional(Type.String({ description: "ask: the background the user needs to decide." })),
	dueAt: Type.Optional(Type.String({ description: "ask: ISO-8601 time by which an answer is needed." })),
	requester: Type.Optional(Type.String({ description: "ask: who asked, when it is not the user." })),
	workstream: Type.Optional(Type.String({ description: "ask: the workstream this decision belongs to." })),
	id: Type.Optional(Type.Number({ description: "answer, withdraw, get: the decision id." })),
	answer: Type.Optional(Type.String({ description: "answer: the user's answer, in their words." })),
	name: Type.Optional(Type.String({ description: "track: the workstream name (unique, case-insensitive)." })),
	status: Type.Optional(
		stringEnum(["active", "waiting", "blocked", "done"] as const, "track: the workstream status."),
	),
	next: Type.Optional(Type.String({ description: "track: the next step; empty string clears it." })),
	blockedOn: Type.Optional(Type.String({ description: "track: who or what it waits on; empty string clears it." })),
	owner: Type.Optional(Type.String({ description: "track: who owns it; empty string clears it." })),
});

export type DeskParams = Static<typeof DeskParamsSchema>;
