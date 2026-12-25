import { StringEnum } from "@earendil-works/pi-ai";
import { type Static, type TUnsafe, Type } from "typebox";

// pi-ai >= 1.6 types `StringEnum` as a pi-schema `Schema`, which TypeBox's `Static` cannot read.
// Wrapping it in `Type.Unsafe` keeps the provider-safe JSON and restores the literal union.
function stringEnum<const T extends readonly string[]>(values: T, description: string): TUnsafe<T[number]> {
	return Type.Unsafe<T[number]>(StringEnum(values, { description }));
}

export const TOOL_NAME = "memory";
export const TOOL_LABEL = "Memory";

export const MEMORY_ACTIONS = ["save", "get", "list", "search", "forget"] as const;
export type MemoryAction = (typeof MEMORY_ACTIONS)[number];

export const MEMORY_KINDS = ["finding", "gotcha", "outcome", "pointer"] as const;

export const MemoryParamsSchema = Type.Object({
	action: stringEnum(
		MEMORY_ACTIONS,
		"save: store one short piece of working knowledge. get: one entry by id. " +
			"list: unexpired entries, newest first. search: unexpired entries whose text or tags match a query. " +
			"forget: delete an entry this session saved.",
	),
	kind: Type.Optional(
		stringEnum(
			MEMORY_KINDS,
			"save: the entry kind — finding (a verified discovery), gotcha (a trap discovered while working), " +
				"outcome (the verdict of an important command or test, one line) or pointer (a location or map entry). " +
				"list, search: filter by kind.",
		),
	),
	text: Type.Optional(
		Type.String({
			description: "save: the knowledge, at most 2000 characters; never file contents.",
		}),
	),
	tags: Type.Optional(
		Type.Array(Type.String(), {
			description: "save: optional short labels.",
		}),
	),
	workstream: Type.Optional(
		Type.String({
			description: "save: optional loose label naming a desk workstream. list: filter by workstream.",
		}),
	),
	ttlMs: Type.Optional(
		Type.Number({
			description: "save: lifetime in milliseconds, from 1 to 604800000 (7 days). Default: 48 hours.",
		}),
	),
	id: Type.Optional(
		Type.Number({
			description: "get, forget: the entry id.",
		}),
	),
	query: Type.Optional(
		Type.String({
			description: "search: substring to find in entry text or tag values, case-insensitive for ASCII letters.",
		}),
	),
	tag: Type.Optional(
		Type.String({
			description: "list: filter by one exact tag, case-insensitive for ASCII letters.",
		}),
	),
	limit: Type.Optional(
		Type.Number({
			description: "list, search: maximum entries to return, 1 to 100. Default: 30.",
		}),
	),
});

export type MemoryParams = Static<typeof MemoryParamsSchema>;
