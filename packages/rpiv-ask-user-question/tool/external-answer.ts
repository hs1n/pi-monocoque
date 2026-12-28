import type { QuestionAnswer, QuestionnaireResult, QuestionParams } from "./types.js";

/** The longest `via` label kept; longer ones are cut. */
export const VIA_MAX = 80;

/**
 * The questionnaire result for an `rpiv:ask-user:answer` payload, or undefined
 * when it is not for `toolCallId` or does not answer every question exactly
 * once with non-empty text. An answer equal to an option label picks that
 * option; any other text is a custom answer.
 */
export function externalAnswerResult(
	payload: unknown,
	toolCallId: string,
	params: QuestionParams,
): QuestionnaireResult | undefined {
	if (typeof payload !== "object" || payload === null) return undefined;
	const p = payload as { toolCallId?: unknown; answers?: unknown; via?: unknown };
	if (p.toolCallId !== toolCallId || !Array.isArray(p.answers)) return undefined;
	const byIndex = new Map<number, string>();
	for (const entry of p.answers) {
		const { questionIndex, answer } = (entry ?? {}) as { questionIndex?: unknown; answer?: unknown };
		if (typeof questionIndex !== "number" || !Number.isInteger(questionIndex)) return undefined;
		if (typeof answer !== "string" || answer.trim() === "" || byIndex.has(questionIndex)) return undefined;
		byIndex.set(questionIndex, answer.trim());
	}
	if (byIndex.size !== params.questions.length) return undefined;
	const answers: QuestionAnswer[] = [];
	for (const [questionIndex, question] of params.questions.entries()) {
		const text = byIndex.get(questionIndex);
		if (text === undefined) return undefined;
		const option = question.options.find((o) => o.label === text);
		if (question.multiSelect) {
			answers.push(
				option
					? { questionIndex, question: question.question, kind: "multi", answer: null, selected: [option.label] }
					: { questionIndex, question: question.question, kind: "multi", answer: text, selected: [] },
			);
		} else if (option) {
			answers.push({
				questionIndex,
				question: question.question,
				kind: "option",
				answer: option.label,
				...(option.preview ? { preview: option.preview } : {}),
			});
		} else answers.push({ questionIndex, question: question.question, kind: "custom", answer: text });
	}
	const via = typeof p.via === "string" ? cleanVia(p.via) : "";
	return { answers, cancelled: false, answeredVia: via || "another extension" };
}

/** One line of printable text, at most `VIA_MAX` characters. */
function cleanVia(text: string): string {
	const line = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
	return line.length > VIA_MAX ? `${line.slice(0, VIA_MAX - 1)}…` : line;
}
