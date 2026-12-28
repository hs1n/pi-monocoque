/**
 * title — turn one user prompt into a short session title with one side call
 * to the session model. Every failure path returns a usable fallback title
 * built from the prompt, so naming is best effort and never blocks the prompt.
 */

import type { AssistantMessage, Message, Model, Usage } from "@earendil-works/pi-ai";
import { type CompleteSimpleFn, loadPromptText } from "@hs1n/mono-sidecall";

export const TITLE_SYSTEM_PROMPT = loadPromptText(new URL("./prompts/session-title.txt", import.meta.url));
export const MAX_TITLE_LENGTH = 40;
const MAX_PROMPT_LENGTH = 4000;
const MAX_REPLY_LENGTH = 1500;
/** Room for a model that reasons before it answers; a title itself is a few tokens. */
const MAX_TITLE_TOKENS = 256;
const FALLBACK_TITLE = "New session";

/** The usage of the title call, so the caller can record it in the parent session. */
export interface TitleUsageReport {
	provider: string;
	model: string;
	usage: Usage;
}

export type TitleResult = {
	ok: boolean;
	title: string;
	message?: string;
	report?: TitleUsageReport;
};

function textParts(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			const p = part as { type?: unknown; text?: unknown };
			return p?.type === "text" && typeof p.text === "string" ? p.text : "";
		})
		.filter((text) => text !== "")
		.join("\n")
		.trim();
}

/** The usage report of a title response, when it names a provider and a model. */
function usageReport(response: AssistantMessage, model: Model<any>): TitleUsageReport | undefined {
	const usage = response.usage;
	if (!usage) return undefined;
	const provider = response.provider || model.provider;
	const modelId = response.responseModel || response.model || model.id;
	if (!provider || !modelId) return undefined;
	return { provider, model: modelId, usage };
}

export function truncateTitle(text: string, maxLength = MAX_TITLE_LENGTH): string {
	const chars = Array.from(text);
	if (chars.length <= maxLength) return chars.join("");
	return `${chars
		.slice(0, Math.max(0, maxLength - 1))
		.join("")
		.trimEnd()}…`;
}

function normalizeLine(line: string): string {
	return line
		.replace(/^(?:session\s+)?(?:title|name)\s*[:：-]\s*/i, "")
		.replace(/^(?:標題|名稱)\s*[:：-]\s*/u, "")
		.replace(/^[\s"'`*_]+|[\s"'`*_]+$/g, "")
		.replace(/\s+/g, " ")
		.replace(/[.。!！?？;；,，]+$/u, "")
		.trim();
}

/** The fallback title: the first non-empty line of the prompt, trimmed. */
export function fallbackTitle(prompt: string): string {
	const first = prompt.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
	const normalized = normalizeLine(first);
	return truncateTitle(normalized || FALLBACK_TITLE);
}

/** Parse a model reply into a one-line title; `undefined` when nothing usable is left. */
export function parseTitle(reply: string): string | undefined {
	const line = reply
		.split(/\r?\n/)
		.map((part) => part.trim())
		.find((part) => part !== "" && !part.startsWith("```"));
	if (!line) return undefined;
	const cleaned = normalizeLine(line);
	return cleaned ? truncateTitle(cleaned) : undefined;
}

export interface TitleInput {
	completeSimple: CompleteSimpleFn;
	model: Model<any>;
	sessionId: string;
	prompt: string;
	/** The start of the assistant's reply, for a first prompt that says little by itself. */
	reply?: string;
	signal?: AbortSignal;
}

/**
 * The title request's one user message. The prompt is quoted in tags, with an
 * explicit "name it, do not answer it": sent bare, a model tends to answer the
 * prompt ("Sure, let me look…") and that answer became the title.
 */
export function titleRequest(prompt: string, reply?: string): string {
	const parts = [
		"Name this session. Do not answer or carry out the message; reply with only the title.",
		"",
		"<first_message>",
		prompt.slice(0, MAX_PROMPT_LENGTH),
		"</first_message>",
	];
	const replyText = reply?.trim();
	if (replyText)
		parts.push("", "<assistant_reply_start>", replyText.slice(0, MAX_REPLY_LENGTH), "</assistant_reply_start>");
	return parts.join("\n");
}

/**
 * Whether a first prompt says too little to name the task by itself ("繼續",
 * "look at this"). A CJK character counts 1 and a Latin word 2, so both
 * scripts need about the same content: under 8 units says little.
 */
export function saysLittle(prompt: string): boolean {
	const cjk = prompt.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0;
	const words =
		prompt
			.match(/[\p{L}\p{N}_]+/gu)
			?.filter((w) => !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(w)).length ??
		0;
	return cjk + 2 * words < 8;
}

export async function generateSessionTitle(input: TitleInput): Promise<TitleResult> {
	const fallback = fallbackTitle(input.prompt);
	const messages: Message[] = [
		{
			role: "user",
			timestamp: Date.now(),
			content: titleRequest(input.prompt, input.reply),
		},
	];
	try {
		const options = input.signal
			? { sessionId: input.sessionId, maxTokens: MAX_TITLE_TOKENS, signal: input.signal }
			: { sessionId: input.sessionId, maxTokens: MAX_TITLE_TOKENS };
		const response = await input.completeSimple(
			input.model,
			{ systemPrompt: TITLE_SYSTEM_PROMPT, messages, tools: [] },
			options,
		);
		const report = usageReport(response, input.model);
		if (response.stopReason === "aborted") {
			return { ok: false, title: fallback, message: "title call aborted", report };
		}
		if (response.stopReason === "error") {
			return { ok: false, title: fallback, message: response.errorMessage ?? "title call failed", report };
		}
		const text = textParts(response.content);
		const title = parseTitle(text);
		if (!title) {
			return { ok: false, title: fallback, message: `unreadable title reply: ${text.slice(0, 80)}`, report };
		}
		return { ok: true, title, report };
	} catch (error) {
		return { ok: false, title: fallback, message: error instanceof Error ? error.message : String(error) };
	}
}
