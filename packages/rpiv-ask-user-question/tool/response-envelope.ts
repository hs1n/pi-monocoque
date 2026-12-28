import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { formatAnswerScalar } from "./format-answer.js";
import type { QuestionAnswer, QuestionnaireResult, QuestionParams } from "./types.js";

export const DECLINE_MESSAGE = "User declined to answer questions";
export const ENVELOPE_PREFIX = "User has answered your questions:";
export const ENVELOPE_SUFFIX = "You can now continue with the user's answers in mind.";

/**
 * Map a `QuestionnaireResult` (or null/cancelled) to the LLM-facing tool envelope.
 * Pure of `(result, params)`; cancelled and "no segments" both fall to `DECLINE_MESSAGE`
 * so the model sees a single canonical "didn't answer" signal regardless of why.
 * "No segments" means no answers AND no global note — the `global note:` segment is
 * pushed before the zero-segments check, so a note-bearing submit with zero answers
 * still yields the answered envelope. A partial submit names the questions left blank
 * in an `unanswered:` segment (and `details.unanswered`, their indexes) so the model can
 * tell "not decided yet" from "settled" (#291); it never counts as an answer, and a fully
 * answered result stays byte-identical.
 */
export function buildQuestionnaireResponse(result: QuestionnaireResult | null | undefined, params: QuestionParams) {
	if (!result || result.cancelled) {
		// Decline text stays canonical even when a global note rides the cancelled result;
		// the note survives in `details` (like partial `answers`) for replay consumers.
		return buildToolResult(DECLINE_MESSAGE, {
			answers: result?.answers ?? [],
			cancelled: true,
			...(result?.globalNote && result.globalNote.length > 0 ? { globalNote: result.globalNote } : {}),
		});
	}
	const segments: string[] = [];
	const unanswered: number[] = [];
	for (let i = 0; i < params.questions.length; i++) {
		const a = result.answers.find((x) => x.questionIndex === i);
		if (a) segments.push(buildAnswerSegment(a));
		else unanswered.push(i);
	}
	const hasGlobalNote = result.globalNote !== undefined && result.globalNote.length > 0;
	if (segments.length === 0 && !hasGlobalNote) {
		return buildToolResult(DECLINE_MESSAGE, { answers: result.answers, cancelled: true });
	}
	if (unanswered.length > 0) segments.push(buildUnansweredSegment(unanswered, params));
	// Global note rides after the per-question segments: raw multiline echo (no
	// reformatting), trailing period mirroring `buildAnswerSegment`'s shape.
	if (hasGlobalNote) segments.push(`global note: ${result.globalNote}.`);
	// Whatever wrote the answer elsewhere is not this dialog, so it is not proof the user gave it.
	if (result.answeredVia) {
		segments.push(
			`answered via ${result.answeredVia}, not in this dialog. Before an irreversible or destructive step that rests on these answers, confirm it with the user in this session.`,
		);
	}
	const details = unanswered.length > 0 ? { ...result, unanswered } : result;
	return buildToolResult(`${ENVELOPE_PREFIX} ${segments.join(" ")} ${ENVELOPE_SUFFIX}`, details);
}

/** `unanswered: "<question>", "<question>".` — the questions shown but left blank on a partial submit. */
export function buildUnansweredSegment(indexes: readonly number[], params: QuestionParams): string {
	return `unanswered: ${indexes.map((i) => `"${params.questions[i]?.question}"`).join(", ")}.`;
}

/**
 * Format a single answer segment for the envelope. Pure of `a`. The `"Q"="A"` shape and
 * the optional `selected preview:` / `user notes:` suffixes are pinned by envelope tests.
 */
export function buildAnswerSegment(a: QuestionAnswer): string {
	const parts: string[] = [`"${a.question}"="${formatAnswerScalar(a, "envelope")}"`];
	if (a.preview && a.preview.length > 0) parts.push(`selected preview: ${a.preview}`);
	if (a.notes && a.notes.length > 0) parts.push(`user notes: ${a.notes}`);
	return `${parts.join(". ")}.`;
}

type StructuredContent = NonNullable<AgentToolResult<unknown>["structuredContent"]>;

function toStructuredContent(details: QuestionnaireResult): StructuredContent {
	return JSON.parse(JSON.stringify(details)) as StructuredContent;
}

export function buildToolResult(
	text: string,
	details: QuestionnaireResult,
): {
	content: Array<{ type: "text"; text: string }>;
	details: QuestionnaireResult;
	structuredContent: StructuredContent;
	isError?: true;
} {
	const result: {
		content: Array<{ type: "text"; text: string }>;
		details: QuestionnaireResult;
		structuredContent: StructuredContent;
		isError?: true;
	} = {
		content: [{ type: "text" as const, text }],
		details,
		structuredContent: toStructuredContent(details),
	};
	// A user decline is a normal result; only an error code marks the result as an error.
	if (details.error !== undefined) result.isError = true;
	return result;
}
