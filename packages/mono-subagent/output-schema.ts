/**
 * output-schema — the TypeBox `outputSchema` for the `Agent` tool.
 *
 * It mirrors the final `AgentToolDetails` shape (optional fields are omitted
 * from `structuredContent` when absent). Kept beside details.ts so a change to
 * the result contract updates both files together.
 */

import { Type } from "typebox";

const TruncationOutputSchema = Type.Object({
	content: Type.String(),
	truncated: Type.Boolean(),
	truncatedBy: Type.Union([Type.Literal("lines"), Type.Literal("bytes"), Type.Null()]),
	totalLines: Type.Number(),
	totalBytes: Type.Number(),
	outputLines: Type.Number(),
	outputBytes: Type.Number(),
	lastLinePartial: Type.Boolean(),
	firstLineExceedsLimit: Type.Boolean(),
	maxLines: Type.Number(),
	maxBytes: Type.Number(),
});

export const AgentOutputSchema = Type.Object({
	profile: Type.Union([Type.Literal("scout"), Type.Literal("reviewer"), Type.Literal("worker")]),
	description: Type.String(),
	phase: Type.Union([
		Type.Literal("queued"),
		Type.Literal("running"),
		Type.Literal("done"),
		Type.Literal("error"),
		Type.Literal("aborted"),
	]),
	model: Type.Optional(Type.String()),
	stopReason: Type.Optional(Type.String()),
	queuePosition: Type.Optional(Type.Number()),
	toolCalls: Type.Number(),
	recentTools: Type.Array(Type.String()),
	recentCalls: Type.Optional(Type.Array(Type.String())),
	tokens: Type.Object({
		input: Type.Number(),
		output: Type.Number(),
		total: Type.Number(),
	}),
	cost: Type.Number(),
	durationMs: Type.Number(),
	error: Type.Optional(Type.String()),
	truncation: Type.Optional(TruncationOutputSchema),
	fullOutputPath: Type.Optional(Type.String()),
	transcriptPath: Type.Optional(Type.String()),
});
