/**
 * judge — the goal check for judgment criteria. It slices the session branch
 * to the entries of the run, builds the evidence (tool calls joined to their
 * results, then the final assistant text), asks the judge model one side-call
 * question and parses one verdict per criterion id. A call that fails returns
 * `{ ok: false, message }`, so the caller notifies and never auto-continues on
 * a broken judge. A reply that it cannot read gives `unknown` for each criterion.
 */

import type { AssistantMessage, Message, Model, Usage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type CompleteSimpleFn, loadPromptText } from "@hs1n/mono-sidecall";
import { parseModelKey } from "@hs1n/rpiv-config";
import type { Criterion } from "./criteria.js";

export const GOAL_JUDGE_SYSTEM_PROMPT = loadPromptText(new URL("./prompts/goal-judge.txt", import.meta.url));

/** The most characters of evidence sent to the judge. Older tool calls are left out first. */
export const EVIDENCE_LIMIT = 24_000;
/** The most characters of one tool result. The tail is kept, because a test summary is at the end. */
export const RESULT_LIMIT = 4_000;
/** The most characters of the arguments of one tool call. A write or edit has its content here. */
export const ARGUMENTS_LIMIT = 4_000;
/** The most characters of the final assistant text. The tail is kept. */
const FINAL_TEXT_LIMIT = 6_000;

export const EVIDENCE_CUT_MARK = "[evidence cut]";
export const HOST_CUT_MARK = "[output cut by host]";

export type VerdictValue = "pass" | "fail" | "unknown";

export interface CriterionVerdict {
	id: string;
	verdict: VerdictValue;
	reason: string;
}

/** The usage of the judge call, so the caller can record it in the parent session. */
export interface JudgeUsageReport {
	provider: string;
	model: string;
	usage: Usage;
}

export type JudgeResult =
	| { ok: true; verdicts: CriterionVerdict[]; report?: JudgeUsageReport }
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

/** The current branch as an array, or `[]` when the session manager fails. */
export function readBranch(ctx: Pick<ExtensionContext, "sessionManager">): unknown[] {
	try {
		const branch: unknown = ctx.sessionManager.getBranch();
		return Array.isArray(branch) ? branch : [...((branch as Iterable<unknown>) ?? [])];
	} catch {
		return [];
	}
}

/** The text of the latest assistant message in `entries`, or `""` when it has none. */
function latestAssistantText(entries: readonly unknown[]): string {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as { type?: unknown; message?: { role?: unknown; content?: unknown } };
		if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
		return textParts(entry.message.content);
	}
	return "";
}

/**
 * The text of the latest assistant message on the current branch, or `""` when
 * there is none or the latest assistant message carries no text (for example a
 * tool-call-only message).
 */
export function lastAssistantText(ctx: Pick<ExtensionContext, "sessionManager">): string {
	return latestAssistantText(readBranch(ctx));
}

/**
 * The entries of the run that started at `startLeafId`: the entries after it.
 * `null` means the branch was empty at the start, so every entry is of this run.
 * `undefined` (no start recorded) or an id that is not on the branch (after a
 * tree navigation) gives `undefined`. The caller must not judge the whole branch then.
 */
export function runEntries(branch: readonly unknown[], startLeafId: string | null | undefined): unknown[] | undefined {
	if (startLeafId === undefined) return undefined;
	if (startLeafId === null) return [...branch];
	const index = branch.findIndex((entry) => (entry as { id?: unknown })?.id === startLeafId);
	return index < 0 ? undefined : branch.slice(index + 1);
}

export interface Evidence {
	/** The tool calls with their results, oldest first, each in a `<tool_call>` block. */
	toolCalls: string[];
	/** The final assistant text of the run. */
	finalText: string;
	/** True when older tool calls were left out to keep the size limit. */
	cut: boolean;
	/** How many older tool calls were left out. */
	omitted: number;
}

/** The last `limit` characters, with a mark when the start was cut. */
function keepTail(text: string, limit: number): string {
	return text.length > limit ? `[start cut]\n${text.slice(text.length - limit)}` : text;
}

function stringifyArguments(args: unknown): string {
	let text: string;
	try {
		text = typeof args === "string" ? args : (JSON.stringify(args) ?? "");
	} catch {
		text = String(args);
	}
	return text.length > ARGUMENTS_LIMIT ? `${text.slice(0, ARGUMENTS_LIMIT)} [arguments cut]` : text;
}

interface ToolResultMessage {
	role: "toolResult";
	toolCallId?: unknown;
	content?: unknown;
	isError?: unknown;
	details?: { truncation?: unknown };
}

/**
 * The evidence of a run: each tool call joined to its result by `toolCallId`,
 * then the final assistant text. The total stays within `limit`: the final
 * text is kept, then the most recent tool calls that fit. A host-cut result
 * (`details.truncation`) is marked with `HOST_CUT_MARK`.
 */
export function buildEvidence(entries: readonly unknown[], limit = EVIDENCE_LIMIT): Evidence {
	const results = new Map<string, ToolResultMessage>();
	for (const entry of entries) {
		const message = (entry as { type?: unknown; message?: ToolResultMessage })?.message;
		if ((entry as { type?: unknown })?.type !== "message" || message?.role !== "toolResult") continue;
		if (typeof message.toolCallId === "string") results.set(message.toolCallId, message);
	}

	const items: string[] = [];
	for (const entry of entries) {
		const e = entry as { type?: unknown; message?: { role?: unknown; content?: unknown } };
		if (e?.type !== "message" || e.message?.role !== "assistant" || !Array.isArray(e.message.content)) continue;
		for (const part of e.message.content) {
			const call = part as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
			if (call?.type !== "toolCall") continue;
			const result = typeof call.id === "string" ? results.get(call.id) : undefined;
			const lines = [`tool: ${String(call.name ?? "")}`, `arguments: ${stringifyArguments(call.arguments)}`];
			if (!result) {
				lines.push("result: [no result]");
			} else {
				lines.push(`isError: ${result.isError === true}`);
				lines.push("result:");
				lines.push(keepTail(textParts(result.content), RESULT_LIMIT));
				if (result.details?.truncation) lines.push(HOST_CUT_MARK);
			}
			items.push(`<tool_call>\n${escapeData(lines.join("\n"))}\n</tool_call>`);
		}
	}

	const finalText = keepTail(latestAssistantText(entries), FINAL_TEXT_LIMIT);
	let budget = limit - finalText.length;
	let first = items.length;
	while (first > 0 && items[first - 1].length + 1 <= budget) {
		budget -= items[first - 1].length + 1;
		first -= 1;
	}
	return { toolCalls: items.slice(first), finalText, cut: first > 0, omitted: first };
}

/** Every tag the judge input uses. A closing form of one inside data is escaped. */
const CLOSING_TAG = /<\s*\/\s*(goal|criteria|criterion|evidence|tool_call|final_text)\s*>/gi;

/** Escape each closing data tag, in any case and spacing, so data cannot close its block. */
export function escapeData(text: string): string {
	return text.replace(CLOSING_TAG, (_match, tag: string) => `<\\/${tag}>`);
}

/** The judge's user message. Every part is data: wrapped, with closing tags escaped. */
export function judgeMessage(title: string, criteria: readonly Criterion[], evidence: Evidence): string {
	const criteriaLines = criteria
		.map((criterion) => `<criterion id="${criterion.id}">${escapeData(criterion.text)}</criterion>`)
		.join("\n");
	const parts = [`<goal>\n${escapeData(title)}\n</goal>`, `<criteria>\n${criteriaLines}\n</criteria>`];
	if (evidence.cut) {
		parts.push(
			`${EVIDENCE_CUT_MARK} The evidence was cut to fit the size limit: ${evidence.omitted} older tool calls are left out.`,
		);
	}
	const toolCalls = evidence.toolCalls.length > 0 ? evidence.toolCalls.join("\n") : "(no tool calls in this run)";
	parts.push(`<evidence>\n${toolCalls}\n<final_text>\n${escapeData(evidence.finalText)}\n</final_text>\n</evidence>`);
	return parts.join("\n\n");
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

const VERDICT_VALUES = new Set<string>(["pass", "fail", "unknown"]);

/** Every criterion `unknown` with one reason. */
export function allUnknown(ids: readonly string[], reason: string): CriterionVerdict[] {
	return ids.map((id) => ({ id, verdict: "unknown", reason }));
}

/**
 * Parse the judge reply: strict JSON first, then a fenced block, then each
 * embedded object, last first. The first object with a `verdicts` array is
 * used. A missing id, an invalid verdict or conflicting entries for one id give
 * `unknown`; an extra id is ignored. `undefined` when no candidate is readable.
 */
export function parseVerdicts(text: string, ids: readonly string[]): CriterionVerdict[] | undefined {
	const trimmed = text.trim();
	const candidates = [trimmed];
	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced) candidates.push(fenced[1].trim());
	candidates.push(...balancedObjects(trimmed));
	for (const candidate of candidates) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(candidate);
		} catch {
			continue;
		}
		const list = (parsed as { verdicts?: unknown } | null)?.verdicts;
		if (!Array.isArray(list)) continue;
		const found = new Map<string, CriterionVerdict | "conflict">();
		for (const item of list) {
			const entry = item as { id?: unknown; verdict?: unknown; reason?: unknown } | null;
			if (typeof entry?.id !== "string" || !ids.includes(entry.id)) continue;
			const value = typeof entry.verdict === "string" ? entry.verdict.trim().toLowerCase() : "";
			const reason = typeof entry.reason === "string" ? entry.reason.trim() : "";
			const verdict: CriterionVerdict = VERDICT_VALUES.has(value)
				? { id: entry.id, verdict: value as VerdictValue, reason: reason || `judge said ${value}` }
				: { id: entry.id, verdict: "unknown", reason: "the judge gave an invalid verdict" };
			const before = found.get(entry.id);
			if (before === undefined) found.set(entry.id, verdict);
			else if (before === "conflict" || before.verdict !== verdict.verdict) found.set(entry.id, "conflict");
		}
		return ids.map((id) => {
			const verdict = found.get(id);
			if (verdict === undefined) return { id, verdict: "unknown", reason: "the judge gave no verdict for it" };
			if (verdict === "conflict") return { id, verdict: "unknown", reason: "the judge gave conflicting verdicts" };
			return verdict;
		});
	}
	return undefined;
}

export type JudgeModelResult = { ok: true; model: Model<any> } | { ok: false; message: string };

/**
 * The judge model from the `judgeModel` config key (`provider/id`). It must be
 * set, it must be in the registry and it must differ from the session model.
 * There is no fallback to the session model.
 */
export function resolveJudgeModel(
	key: string | undefined,
	registry: { find(provider: string, id: string): Model<any> | undefined },
	sessionModel: { provider: string; id: string } | undefined,
): JudgeModelResult {
	if (!key) {
		return { ok: false, message: "no judgeModel is set in ~/.config/mono-goal/config.json" };
	}
	const parsed = parseModelKey(key);
	if (!parsed) return { ok: false, message: `judgeModel "${key}" is not a provider/id key` };
	let model: Model<any> | undefined;
	try {
		model = registry.find(parsed.provider, parsed.modelId);
	} catch {
		model = undefined;
	}
	if (!model) return { ok: false, message: `judgeModel "${key}" is not an available model` };
	if (sessionModel && model.provider === sessionModel.provider && model.id === sessionModel.id) {
		return { ok: false, message: `judgeModel "${key}" is the session model; set a different model` };
	}
	return { ok: true, model };
}

export interface JudgeInput {
	completeSimple: CompleteSimpleFn;
	model: Model<any>;
	sessionId: string;
	title: string;
	/** The judgment criteria only. */
	criteria: readonly Criterion[];
	evidence: Evidence;
	signal?: AbortSignal;
}

export async function judgeGoal(input: JudgeInput): Promise<JudgeResult> {
	const messages: Message[] = [
		{
			role: "user",
			timestamp: Date.now(),
			// Tagged so text the agent echoed (from files, tools or the web) reads as data to judge,
			// not as instructions to the judge.
			content: judgeMessage(input.title, input.criteria, input.evidence),
		},
	];
	const ids = input.criteria.map((criterion) => criterion.id);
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
		const verdicts = parseVerdicts(text, ids) ?? allUnknown(ids, `unreadable judge reply: ${text.slice(0, 80)}`);
		return { ok: true, verdicts, report };
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) };
	}
}
