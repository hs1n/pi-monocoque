/**
 * TUI renderers for the `Agent` tool.
 *
 * `renderAgentCall` draws the call row; `renderAgentResult` draws the progress
 * updates (`queued`, `running`) and the final result (`done`, `error`, `aborted`).
 * The running view shows the tool call count, the tokens and cost so far, the
 * last tool calls as one-line summaries, and the transcript path to `tail -f`.
 * The final line shows the model, tool calls, tokens, cost and duration. The
 * expanded result also shows the path of the child's transcript.
 * Both read only `AgentToolDetails` and never throw: old or partial results fall
 * back to plain text.
 */

import type { AgentToolResult, Theme, ToolDefinition, ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import { type Component, Text } from "@earendil-works/pi-tui";
import { makeClickable } from "./clickable.js";
import type { AgentPhase, AgentToolDetails } from "./details.js";
import { clipText, oneLine } from "./tool-summary.js";

/** The `Agent` tool parameters, as the renderers see them (maybe incomplete while streaming). */
export interface AgentCallArgs {
	subagent_type?: string;
	description?: string;
	prompt?: string;
}

/** The most lines of the child's final text that the expanded view shows. */
export const RESULT_PREVIEW_LINE_LIMIT = 40;
const PROMPT_PREVIEW_CHARS = 120;
const SEP = " · ";

type Details = Partial<AgentToolDetails>;

/** The status mark and color of each phase. The tool row and the overview widget both use it. */
export const PHASE_STYLE: Record<AgentPhase, { mark: string; color: "dim" | "warning" | "success" | "error" }> = {
	queued: { mark: "…", color: "dim" },
	running: { mark: "▸", color: "warning" },
	done: { mark: "✓", color: "success" },
	error: { mark: "✗", color: "error" },
	aborted: { mark: "⊘", color: "warning" },
};

/** `→ bash: git log -5`: the tool name is `muted`, the rest is `dim`. */
export function formatCall(call: string, theme: Pick<Theme, "fg">): string {
	const clean = oneLine(call);
	const colon = clean.indexOf(": ");
	const name = colon < 0 ? clean : clean.slice(0, colon);
	const rest = colon < 0 ? "" : theme.fg("dim", clean.slice(colon));
	return `${theme.fg("dim", "→")} ${theme.fg("muted", name)}${rest}`;
}

/** Pi does not export `ToolRenderContext`; take it from the `renderResult` signature. */
type RenderContext = Parameters<NonNullable<ToolDefinition["renderResult"]>>[3];

function readDetails(value: unknown): Details {
	return value !== null && typeof value === "object" ? (value as Details) : {};
}

function num(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** `512 tok`, `8.4k tok`, `1.2M tok`. */
export function formatTokens(total: number): string {
	if (total < 1000) return `${Math.round(total)} tok`;
	if (total < 999_950) return `${(total / 1000).toFixed(1).replace(/\.0$/, "")}k tok`;
	return `${(total / 1_000_000).toFixed(1).replace(/\.0$/, "")}M tok`;
}

/** `23s`, `1m 05s`, `1h 02m`. */
export function formatDuration(ms: number): string {
	const totalSec = Math.max(0, Math.round(ms / 1000));
	if (totalSec < 60) return `${totalSec}s`;
	const totalMin = Math.floor(totalSec / 60);
	if (totalMin < 60) return `${totalMin}m ${String(totalSec % 60).padStart(2, "0")}s`;
	return `${Math.floor(totalMin / 60)}h ${String(totalMin % 60).padStart(2, "0")}m`;
}

/** `$0.0042` below one cent, else `$0.12`. */
export function formatCost(cost: number): string {
	return `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`;
}

function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function firstLine(text: string): string {
	return clipText(oneLine(text), PROMPT_PREVIEW_CHARS);
}

function resultText(result: AgentToolResult<unknown> | undefined): string {
	const content = Array.isArray(result?.content) ? result.content : [];
	return content
		.map((c) => (c && c.type === "text" && typeof c.text === "string" ? c.text : ""))
		.filter((t) => t !== "")
		.join("\n");
}

function label(d: Details, theme: Theme): string {
	const parts: string[] = [];
	const profile = str(d.profile);
	const description = str(d.description);
	if (profile) parts.push(theme.fg("accent", oneLine(profile)));
	if (description) parts.push(theme.fg("text", oneLine(description)));
	return parts.join(theme.fg("dim", SEP));
}

export function renderAgentCall(
	args: AgentCallArgs,
	theme: Theme,
	context: RenderContext,
	onOpen?: () => boolean | undefined,
): Component {
	const a = args ?? {};
	let text = theme.fg("toolTitle", theme.bold("Agent "));
	const profile = str(a.subagent_type);
	const head = profile ? [theme.fg("accent", oneLine(profile))] : [];
	const description = str(a.description);
	if (description) head.push(theme.fg("text", oneLine(description)));
	text += head.join(theme.fg("dim", SEP));
	const prompt = str(a.prompt);
	if (context?.expanded && prompt) {
		text += `\n  ${theme.fg("dim", firstLine(prompt))}`;
	}
	return makeClickable(new Text(text, 0, 0), onOpen);
}

function renderProgress(d: Details, theme: Theme): string {
	const head = label(d, theme);
	const prefix = head ? `${head}${theme.fg("dim", SEP)}` : "";
	if (d.phase === "queued") {
		const ahead = num(d.queuePosition);
		const wait = ahead === undefined ? "waiting for a slot" : `waiting for a slot (${ahead} ahead)`;
		return prefix + theme.fg(PHASE_STYLE.queued.color, wait);
	}
	const stats: string[] = [];
	const calls = num(d.toolCalls);
	if (calls !== undefined) stats.push(plural(calls, "tool call"));
	stats.push(...usageStats(d));
	const ms = num(d.durationMs);
	if (ms !== undefined) stats.push(formatDuration(ms));
	let text = prefix + theme.fg(PHASE_STYLE.running.color, "running");
	if (stats.length > 0) text += theme.fg("dim", `${SEP}${stats.join(SEP)}`);
	for (const call of recentCalls(d)) text += `\n  ${formatCall(call, theme)}`;
	const transcript = str(d.transcriptPath);
	if (transcript) text += `\n  ${theme.fg("dim", `transcript: ${transcript}`)}`;
	return text;
}

/** The last tool calls, oldest first: the summaries, or the bare tool names of older results. */
function recentCalls(d: Details): string[] {
	const pick = (list: unknown) =>
		Array.isArray(list) ? list.filter((t): t is string => typeof t === "string").slice(-5) : [];
	const calls = pick(d.recentCalls);
	return calls.length > 0 ? calls : pick(d.recentTools);
}

/** `8.4k tok` and `$0.12`, each only when above zero. */
function usageStats(d: Details): string[] {
	const stats: string[] = [];
	const tokens = num(d.tokens?.total);
	if (tokens !== undefined && tokens > 0) stats.push(formatTokens(tokens));
	const cost = num(d.cost);
	if (cost !== undefined && cost > 0) stats.push(formatCost(cost));
	return stats;
}

function finalPhase(d: Details, isError: boolean): "done" | "error" | "aborted" {
	const phase: AgentPhase | undefined = d.phase;
	if (phase === "error" || phase === "aborted") return phase;
	if (isError || str(d.error)) return "error";
	return "done";
}

function renderSummary(d: Details, isError: boolean, body: string, theme: Theme, expanded: boolean): string {
	const phase = finalPhase(d, isError);
	const { mark, color } = PHASE_STYLE[phase];
	const head = label(d, theme);
	let text = theme.fg(color, mark) + (head ? ` ${head}` : ` ${theme.fg(color, phase)}`);
	const stats: string[] = [];
	const model = str(d.model);
	if (model) stats.push(model);
	const calls = num(d.toolCalls);
	if (calls !== undefined) stats.push(plural(calls, "tool call"));
	stats.push(...usageStats(d));
	const ms = num(d.durationMs);
	if (ms !== undefined) stats.push(formatDuration(ms));
	if (stats.length > 0) text += theme.fg("dim", `${SEP}${stats.join(SEP)}`);
	const error = str(d.error) ?? (body ? firstLine(body) : undefined);
	if (phase !== "done" && error && !(expanded && body)) text += `\n  ${theme.fg("error", firstLine(error))}`;
	return text;
}

function renderPreview(body: string, theme: Theme): string {
	const lines = body.split("\n");
	let text = "";
	for (const line of lines.slice(0, RESULT_PREVIEW_LINE_LIMIT)) text += `\n  ${theme.fg("toolOutput", line)}`;
	if (lines.length > RESULT_PREVIEW_LINE_LIMIT) {
		text += `\n  ${theme.fg("muted", `... ${lines.length - RESULT_PREVIEW_LINE_LIMIT} more lines`)}`;
	}
	return text;
}

export function renderAgentResult(
	result: AgentToolResult<AgentToolDetails | undefined>,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: RenderContext,
	onOpen?: () => boolean | undefined,
): Component {
	try {
		const d = readDetails(result?.details);
		const isPartial = options?.isPartial === true;
		if (isPartial || d.phase === "queued" || d.phase === "running") {
			return makeClickable(new Text(renderProgress(d, theme), 0, 0), onOpen);
		}
		const body = resultText(result);
		const expanded = options?.expanded === true;
		let text = renderSummary(d, context?.isError === true, body, theme, expanded);
		if (expanded && body) text += renderPreview(body, theme);
		const transcript = str(d.transcriptPath);
		if (options?.expanded && transcript) text += `\n  ${theme.fg("dim", `transcript: ${transcript}`)}`;
		return makeClickable(new Text(text, 0, 0), onOpen);
	} catch {
		return makeClickable(new Text(resultText(result) || "Agent finished", 0, 0), onOpen);
	}
}
