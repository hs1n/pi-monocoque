import { LIMITS, type NewDecision } from "@hs1n/mono-desk-store";

/**
 * The channel `ask_user_question` listens on while its dialog waits. A name
 * only, as with `QUESTION_TOOL_NAME`: no import from that package.
 */
export const ASK_USER_ANSWER_CHANNEL = "rpiv:ask-user:answer";
/** Emitted by `ask_user_question` as its dialog opens; `answerable` says it listens for an answer. */
export const ASK_USER_PROMPT_CHANNEL = "rpiv:ask-user:prompt";
/** Emitted by `ask_user_question` when it took an answer sent on `ASK_USER_ANSWER_CHANNEL`. */
export const ASK_USER_ANSWERED_CHANNEL = "rpiv:ask-user:answered";

/** Shown in the asking session when its dialog did not take the user's answers from the desk. */
export const DIALOG_NOT_TAKEN_NOTICE =
	"The question dialog here did not take your answers from the desk; answer it in this session.";

/** Shown in the asking session when the desk refused a copy of its dialog's questions. */
export function formatDialogNotCopiedNotice(reason: string): string {
	return `desk: this question dialog is not on the desk (${reason}); answer it in this session.`;
}

/** Where the agent is told the answers came from. */
export const DIALOG_VIA = "the user's desk (/desk, from another Pi session)";

/** The suffix `ask_user_question` asks agents to put on the option they recommend. */
const RECOMMENDED_SUFFIX = "(Recommended)";

export interface DialogQuestion {
	question: string;
	options: Array<{ label: string; description: string }>;
	multiSelect: boolean;
}

/**
 * The questions of an `ask_user_question` prompt event (or its arguments: the
 * same shape), or undefined when they are not that shape.
 */
export function dialogQuestions(args: unknown): DialogQuestion[] | undefined {
	const questions = (args as { questions?: unknown } | undefined)?.questions;
	if (!Array.isArray(questions) || questions.length === 0) return undefined;
	const out: DialogQuestion[] = [];
	for (const q of questions) {
		const { question, options, multiSelect } = (q ?? {}) as {
			question?: unknown;
			options?: unknown;
			multiSelect?: unknown;
		};
		if (typeof question !== "string" || question.trim() === "" || !Array.isArray(options)) return undefined;
		const parsed = options.flatMap((o) => {
			const { label, description } = (o ?? {}) as { label?: unknown; description?: unknown };
			return typeof label === "string" && label.trim() !== ""
				? [{ label, description: typeof description === "string" ? description : "" }]
				: [];
		});
		out.push({ question, options: parsed, multiSelect: multiSelect === true });
	}
	return out;
}

/**
 * The desk copy of question `index` of dialog `call`. The first line is the
 * question; the rest of it and the option descriptions go in the context,
 * after a sentence that says the agent is stopped. The option labels are kept as
 * given, so a pick on the desk matches the dialog's option.
 */
export function dialogDecision(q: DialogQuestion, index: number, call: string, source: string): NewDecision {
	const [first = "", ...rest] = q.question.trim().split("\n");
	const options = q.options.slice(0, LIMITS.options).map((o) => o.label.slice(0, LIMITS.option));
	const recommended = options.find((label) => label.trim().endsWith(RECOMMENDED_SUFFIX));
	// One paragraph: desk text is shown on one line (`clean` folds newlines).
	const described = q.options.filter((o) => o.description.trim());
	const context = [
		"The asking agent is stopped in a question dialog until this is answered; answering here answers that dialog (withdrawing it here does not close the dialog).",
		rest.join(" ").trim(),
		described.length > 0 ? `Options: ${described.map((o) => `${o.label}: ${o.description.trim()}`).join("; ")}.` : "",
		q.multiSelect ? "Several answers are allowed: pick one, or type them all with t." : "",
	]
		.filter((part) => part !== "")
		.join(" ");
	return {
		question: first.trim().slice(0, LIMITS.question),
		options,
		source,
		context: context.slice(0, LIMITS.context),
		...(recommended ? { recommended } : {}),
		dialog: { call, index },
	};
}
