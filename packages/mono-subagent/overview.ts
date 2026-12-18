/**
 * overview — the state model of the live overview of `Agent` dispatches.
 *
 * Pure code: no UI and no timers. `reduceOverview` folds dispatch updates into
 * a list of entries; `formatOverview` turns the list into themed text lines.
 * overview-widget.ts shows the lines in the Pi TUI.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { AgentPhase, AgentToolDetails } from "./details.js";
import { formatCall, formatCost, formatDuration, formatTokens, PHASE_STYLE } from "./render.js";
import { oneLine } from "./tool-summary.js";

/** One dispatch in the overview. */
export interface OverviewEntry {
	/** The tool call id of the dispatch. */
	id: string;
	profile?: string;
	description: string;
	phase: AgentPhase;
	toolCalls: number;
	/** The summary of the latest tool call (`bash: git log -5`), if any. */
	lastCall?: string;
	/** Tokens the child used so far. */
	tokens: number;
	/** Cost of the child so far, in dollars. */
	cost: number;
	/** The time the overview first saw the dispatch, in ms. */
	startedAt: number;
	/** The time the dispatch got a final phase, in ms. */
	endedAt?: number;
}

/** Entries in the order of their first update. */
export type OverviewState = readonly OverviewEntry[];

export type OverviewAction =
	| { type: "update"; id: string; details: Partial<AgentToolDetails>; now: number }
	| { type: "clear" };

const FINAL_PHASES: ReadonlySet<AgentPhase> = new Set(["done", "error", "aborted"]);
const PHASES: ReadonlySet<string> = new Set(["queued", "running", "done", "error", "aborted"]);

function isFinal(phase: AgentPhase): boolean {
	return FINAL_PHASES.has(phase);
}

/** True when the state has entries and each entry has a final phase. */
export function isBatchDone(state: OverviewState): boolean {
	return state.length > 0 && state.every((e) => isFinal(e.phase));
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The newest call summary in the details, or the newest tool name of an older result. */
function latestCall(d: Partial<AgentToolDetails>): string | undefined {
	for (const list of [d.recentCalls, d.recentTools]) {
		if (!Array.isArray(list)) continue;
		const last = text(list[list.length - 1]);
		if (last) return last;
	}
	return undefined;
}

/**
 * Apply one action. An update for a new id starts a new entry. When all old
 * entries are final, a new id starts a new batch: the old entries go first.
 */
export function reduceOverview(state: OverviewState, action: OverviewAction): OverviewState {
	if (action.type === "clear") return [];
	const d = action.details ?? {};
	const index = state.findIndex((e) => e.id === action.id);
	const previous = index >= 0 ? state[index] : undefined;
	const phase: AgentPhase =
		typeof d.phase === "string" && PHASES.has(d.phase) ? d.phase : (previous?.phase ?? "running");
	const entry: OverviewEntry = {
		id: action.id,
		profile: text(d.profile) ?? previous?.profile,
		description: text(d.description) ?? previous?.description ?? "",
		phase,
		toolCalls: finite(d.toolCalls) ?? previous?.toolCalls ?? 0,
		lastCall: latestCall(d) ?? previous?.lastCall,
		tokens: finite(d.tokens?.total) ?? previous?.tokens ?? 0,
		cost: finite(d.cost) ?? previous?.cost ?? 0,
		startedAt: previous?.startedAt ?? action.now,
		endedAt: isFinal(phase) ? (previous?.endedAt ?? action.now) : undefined,
	};
	if (previous) return state.map((e, i) => (i === index ? entry : e));
	return isBatchDone(state) ? [entry] : [...state, entry];
}

const SEP = " · ";

function count(state: OverviewState, phase: AgentPhase): number {
	return state.filter((e) => e.phase === phase).length;
}

/** `8.4k tok` and `$0.12`, each only when above zero. */
function usage(tokens: number, cost: number): string[] {
	const parts: string[] = [];
	if (tokens > 0) parts.push(formatTokens(tokens));
	if (cost > 0) parts.push(formatCost(cost));
	return parts;
}

/** The part of the Pi theme that the overview uses. */
export type OverviewTheme = Pick<Theme, "fg">;

const PLAIN: OverviewTheme = { fg: (_color, value) => value };

/**
 * The dispatch id of each line `formatOverview` returns: the head line has no id,
 * an entry line has its id, and a running entry's latest-call line has the same
 * id. Keep the line order in sync with `formatOverview`.
 */
export function overviewLineEntryIds(state: OverviewState): Array<string | undefined> {
	const ids: Array<string | undefined> = [undefined];
	for (const entry of state) {
		ids.push(entry.id);
		if (entry.phase === "running" && entry.lastCall) ids.push(entry.id);
	}
	return ids;
}

/**
 * The overview as lines: a head line with the phase counts and the batch total
 * of tokens and cost, then one line for each entry. A running entry gets a
 * second line with its latest tool call. The look follows the todo overlay: a
 * `●` head, tree branches, and quiet statistics. Without a theme, the lines are
 * plain text.
 */
export function formatOverview(state: OverviewState, now: number, theme: OverviewTheme = PLAIN): string[] {
	if (state.length === 0) return [];
	const dim = (value: string) => theme.fg("dim", value);
	const totals = (["running", "queued", "done", "error", "aborted"] as const)
		.map((phase) => [phase, count(state, phase)] as const)
		.filter(([, n]) => n > 0)
		.map(([phase, n]) => theme.fg(PHASE_STYLE[phase].color, `${n} ${phase}`));
	const batch = usage(
		state.reduce((sum, e) => sum + e.tokens, 0),
		state.reduce((sum, e) => sum + e.cost, 0),
	);
	const head = isBatchDone(state) ? dim("○ Agents:") : theme.fg("accent", "● Agents:");
	const lines = [`${head} ${totals.join(dim(", "))}${batch.length > 0 ? dim(`${SEP}${batch.join(SEP)}`) : ""}`];
	state.forEach((e, i) => {
		const last = i === state.length - 1;
		const { mark, color } = PHASE_STYLE[e.phase];
		const parts = e.profile ? [theme.fg("accent", oneLine(e.profile))] : [];
		if (e.description) parts.push(theme.fg(isFinal(e.phase) ? "muted" : "text", oneLine(e.description)));
		const tools = `${e.toolCalls} tool${e.toolCalls === 1 ? "" : "s"}`;
		const elapsed = formatDuration((e.endedAt ?? now) - e.startedAt);
		parts.push(dim([tools, ...usage(e.tokens, e.cost), elapsed].join(SEP)));
		// Pad before the color: escape codes must not count as width.
		const status = theme.fg(color, `${mark} ${e.phase.padEnd(7)}`);
		lines.push(`${dim(last ? "└─" : "├─")} ${status} ${parts.join(dim(SEP))}`);
		if (e.phase === "running" && e.lastCall) {
			lines.push(`${dim(last ? " " : "│")}            ${formatCall(e.lastCall, theme)}`);
		}
	});
	return lines;
}
