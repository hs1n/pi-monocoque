/**
 * overview — the state model of the live overview of `Agent` dispatches.
 *
 * Pure code: no UI and no timers. `reduceOverview` folds dispatch updates into
 * a list of entries; `formatOverview` turns the list into themed lines.
 * overview-widget.ts shows the lines in the Pi TUI.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { AgentPhase, AgentToolDetails } from "./details.js";
import { type DispatchRecord, foldDispatch, isFinalPhase, lastToolCallOf } from "./dispatch-state.js";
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
	/** The canonical record this entry projects; the next fold reads its details. */
	record: DispatchRecord;
}

/** Entries in the order of their first update. */
export type OverviewState = readonly OverviewEntry[];

export type OverviewAction =
	| { type: "update"; id: string; details: Partial<AgentToolDetails>; now: number }
	| { type: "clear" };

/** True when the state has entries and each entry has a final phase. */
export function isBatchDone(state: OverviewState): boolean {
	return state.length > 0 && state.every((e) => isFinalPhase(e.phase));
}

function projectOverviewEntry(record: DispatchRecord): OverviewEntry {
	const details = record.details;
	const entry: OverviewEntry = {
		id: record.id,
		profile: details.profile,
		description: details.description,
		phase: details.phase,
		toolCalls: details.toolCalls,
		tokens: details.tokens.total,
		cost: details.cost,
		startedAt: record.startedAt,
		record,
	};
	const lastCall = lastToolCallOf(details);
	if (lastCall) entry.lastCall = lastCall;
	if (record.endedAt !== undefined) entry.endedAt = record.endedAt;
	return entry;
}

/**
 * Apply one action. An update for a new id starts a new entry. When all old
 * entries are final, a new id starts a new batch: the old entries go first.
 */
export function reduceOverview(state: OverviewState, action: OverviewAction): OverviewState {
	if (action.type === "clear") return [];
	const index = state.findIndex((e) => e.id === action.id);
	const previous = index >= 0 ? state[index] : undefined;
	const entry = projectOverviewEntry(foldDispatch(previous?.record, action.id, action.details ?? {}, action.now));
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

/** The most lines the Pi TUI shows in one widget; it cuts a longer widget. */
export const OVERVIEW_MAX_LINES = 10;

/**
 * The overview as lines: a head line with the phase counts and the batch total
 * of tokens and cost, then one line for each entry. A running entry gets a
 * second line with its latest tool call. The overview never has more than
 * `OVERVIEW_MAX_LINES` lines: when the full form is longer, the call lines go,
 * and when the entries alone are too many, a `+N more` line takes the place of
 * the rest. Running and queued entries are kept before finished ones. The look follows the todo overlay: a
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
	const lines: string[] = [
		`${head} ${totals.join(dim(", "))}${batch.length > 0 ? dim(`${SEP}${batch.join(SEP)}`) : ""}`,
	];
	const callLines = state.filter((e) => e.phase === "running" && e.lastCall).length;
	const withCalls = 1 + state.length + callLines <= OVERVIEW_MAX_LINES;
	let shown: readonly OverviewEntry[] = state;
	if (1 + state.length > OVERVIEW_MAX_LINES) {
		const room = OVERVIEW_MAX_LINES - 2;
		const order = [...state.filter((e) => !isFinalPhase(e.phase)), ...state.filter((e) => isFinalPhase(e.phase))];
		const kept = new Set(order.slice(0, room));
		shown = state.filter((e) => kept.has(e));
	}
	const more = state.length - shown.length;
	shown.forEach((e, i) => {
		const last = i === shown.length - 1 && more === 0;
		const { mark, color } = PHASE_STYLE[e.phase];
		const parts = e.profile ? [theme.fg("accent", oneLine(e.profile))] : [];
		if (e.description) parts.push(theme.fg(isFinalPhase(e.phase) ? "muted" : "text", oneLine(e.description)));
		const tools = `${e.toolCalls} tool${e.toolCalls === 1 ? "" : "s"}`;
		const elapsed = formatDuration((e.endedAt ?? now) - e.startedAt);
		parts.push(dim([tools, ...usage(e.tokens, e.cost), elapsed].join(SEP)));
		// Pad before the color: escape codes must not count as width.
		const status = theme.fg(color, `${mark} ${e.phase.padEnd(7)}`);
		lines.push(`${dim(last ? "└─" : "├─")} ${status} ${parts.join(dim(SEP))}`);
		if (withCalls && e.phase === "running" && e.lastCall) {
			lines.push(`${dim(last ? " " : "│")}            ${formatCall(e.lastCall, theme)}`);
		}
	});
	if (more > 0) lines.push(`${dim("└─")} ${dim(`+${more} more`)}`);
	return lines;
}
