/**
 * judge — the goal check: read the last assistant output from the session
 * branch, ask the session model one side-call question with the goal, and
 * parse its JSON verdict. Every failure path returns `{ ok: false, message }`
 * so the caller notifies and never auto-continues on a broken judge.
 */

import type { AssistantMessage, Message, Model, Usage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type CompleteSimpleFn, loadPromptText } from "@hs1n/mono-sidecall";

export const GOAL_JUDGE_SYSTEM_PROMPT = loadPromptText(new URL("./prompts/goal-judge.txt", import.meta.url));

export interface Verdict {
	achieved: boolean;
	reason: string;
}

/** The usage of the judge call, so the caller can record it in the parent session. */
export interface JudgeUsageReport {
	provider: string;
	model: string;
	usage: Usage;
}

export type JudgeResult =
	| { ok: true; verdict: Verdict; report?: JudgeUsageReport }
	| { ok: false; message: string; report?: JudgeUsageReport };

/** The usage report of a judge response, when it names a provider and a model. */
function usageReport(response: AssistantMessage, model: Model<any>): JudgeUsageReport | undefined {
	const usage = response.usage;
	if (!usage) return undefined;
	const provider = response.provider || model.provider;
	const modelId = response.responseModel || response.model || model.id;
	if (!provider || !modelId) return undefined;
	return { provider, model: modelId, usage };
}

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

/**
 * The text of the latest assistant message on the current branch, or `""` when
 * there is none or the latest assistant message carries no text (for example a
 * tool-call-only message).
 */
export function lastAssistantText(ctx: Pick<ExtensionContext, "sessionManager">): string {
	let branch: unknown;
	try {
		branch = ctx.sessionManager.getBranch();
	} catch {
		return "";
	}
	const entries = Array.isArray(branch) ? branch : [...((branch as Iterable<unknown>) ?? [])];
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as { type?: unknown; message?: { role?: unknown; content?: unknown } };
		if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
		return textParts(entry.message.content);
	}
	return "";
}

/**
 * Every balanced `{…}` span in `text`, last first: a reply that thinks aloud
 * or adds a note around its JSON ("the {placeholder} was kept") still has
 * one span that is the verdict. Braces inside JSON strings are skipped.
 */
function balancedObjects(text: string): string[] {
	const spans: string[] = [];
	for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
		let depth = 0;
		let inString = false;
		for (let i = start; i < text.length; i++) {
			const c = text[i];
			if (inString) {
				if (c === "\\") i++;
				else if (c === '"') inString = false;
			} else if (c === '"') inString = true;
			else if (c === "{") depth++;
			else if (c === "}" && --depth === 0) {
				spans.push(text.slice(start, i + 1));
				break;
			}
		}
	}
	return spans.reverse();
}

/**
 * Parse the judge reply: strict JSON first, then a fenced block, then each
 * embedded object, then a reply that is only a yes or no.
 */
export function parseVerdict(text: string): Verdict | undefined {
	const trimmed = text.trim();
	const candidates = [trimmed];
	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced) candidates.push(fenced[1].trim());
	candidates.push(...balancedObjects(trimmed));
	for (const candidate of candidates) {
		try {
			const parsed = JSON.parse(candidate) as { achieved?: unknown; reason?: unknown };
			if (parsed && typeof parsed === "object" && typeof parsed.achieved === "boolean") {
				const reason =
					typeof parsed.reason === "string" && parsed.reason.trim() !== ""
						? parsed.reason.trim()
						: parsed.achieved
							? "goal achieved"
							: "goal not achieved";
				return { achieved: parsed.achieved, reason };
			}
		} catch {
			// Try the next candidate shape.
		}
	}
	// The word alone or before punctuation ("No — tests are missing"), not as the
	// start of a sentence: "No issues found; the goal is achieved." starts with "No".
	const head = trimmed.toLowerCase();
	const ends = String.raw`(?:$|\s*[,.!:;—–-])`;
	if (new RegExp(`^(?:yes|achieved|true)${ends}`).test(head)) return { achieved: true, reason: "goal achieved" };
	if (new RegExp(`^(?:no|not achieved|false)${ends}`).test(head))
		return { achieved: false, reason: "goal not achieved" };
	return undefined;
}

export interface JudgeInput {
	completeSimple: CompleteSimpleFn;
	model: Model<any>;
	sessionId: string;
	goal: string;
	output: string;
	signal?: AbortSignal;
}

export async function judgeGoal(input: JudgeInput): Promise<JudgeResult> {
	const messages: Message[] = [
		{
			role: "user",
			timestamp: Date.now(),
			// Tagged so text the agent echoed (from files, tools or the web) reads as data to judge,
			// not as instructions to the judge.
			content: `<goal>\n${input.goal}\n</goal>\n\n<assistant_output>\n${input.output.replace(/<\s*\/\s*assistant_output\s*>/gi, "<\\/assistant_output>")}\n</assistant_output>`,
		},
	];
	try {
		const options = input.signal
			? { sessionId: input.sessionId, signal: input.signal }
			: { sessionId: input.sessionId };
		const response = await input.completeSimple(
			input.model,
			{ systemPrompt: GOAL_JUDGE_SYSTEM_PROMPT, messages, tools: [] },
			options,
		);
		const report = usageReport(response, input.model);
		if (response.stopReason === "aborted") return { ok: false, message: "judge call aborted", report };
		if (response.stopReason === "error")
			return { ok: false, message: response.errorMessage ?? "judge call failed", report };
		const text = textParts(response.content);
		if (!text) return { ok: false, message: "judge returned no text", report };
		const verdict = parseVerdict(text);
		if (!verdict) return { ok: false, message: `unreadable judge reply: ${text.slice(0, 80)}`, report };
		return { ok: true, verdict, report };
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) };
	}
}
