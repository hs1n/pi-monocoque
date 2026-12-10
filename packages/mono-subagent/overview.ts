/**
 * overview — the state model of the live overview of `Agent` dispatches.
 *
 * Pure code: no UI and no timers. `reduceOverview` folds dispatch updates into
 * a list of entries; `formatOverview` turns the list into plain text lines.
 * overview-widget.ts shows the lines in the Pi TUI.
 */

import type { AgentPhase, AgentToolDetails } from "./details.js";
import { formatDuration } from "./render.js";

/** One dispatch in the overview. */
export interface OverviewEntry {
	/** The tool call id of the dispatch. */
	id: string;
	profile?: string;
	brief?: string;
	description: string;
	phase: AgentPhase;
	toolCalls: number;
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

export function isFinal(phase: AgentPhase): boolean {
	return FINAL_PHASES.has(phase);
}

/** True when the state has entries and each entry has a final phase. */
export function isBatchDone(state: OverviewState): boolean {
	return state.length > 0 && state.every((e) => isFinal(e.phase));
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * Apply one action. An update for a new id starts a new entry. When all old
 * entries are final, a new id starts a new batch: the old entries go first.
 */
export function reduceOverview(state: OverviewState, action: OverviewAction): OverviewState {
	if (action.type === "clear") return [];
	const d = action.details ?? {};
	const phase: AgentPhase = typeof d.phase === "string" && PHASES.has(d.phase) ? d.phase : "running";
	const index = state.findIndex((e) => e.id === action.id);
	const previous = index >= 0 ? state[index] : undefined;
	const entry: OverviewEntry = {
		id: action.id,
		profile: text(d.profile) ?? previous?.profile,
		brief: text(d.brief) ?? previous?.brief,
		description: text(d.description) ?? previous?.description ?? "",
		phase,
		toolCalls: typeof d.toolCalls === "number" ? d.toolCalls : (previous?.toolCalls ?? 0),
		startedAt: previous?.startedAt ?? action.now,
		endedAt: isFinal(phase) ? (previous?.endedAt ?? action.now) : undefined,
	};
	if (previous) return state.map((e, i) => (i === index ? entry : e));
	return isBatchDone(state) ? [entry] : [...state, entry];
}

/** The status mark of each phase. */
export const PHASE_MARKS: Record<AgentPhase, string> = {
	queued: "…",
	running: "▸",
	done: "✓",
	error: "✗",
	aborted: "⊘",
};

const SEP = " · ";

function count(state: OverviewState, phase: AgentPhase): number {
	return state.filter((e) => e.phase === phase).length;
}

/** The overview as plain text: a head line, then one line for each entry. */
export function formatOverview(state: OverviewState, now: number): string[] {
	if (state.length === 0) return [];
	const totals = (["running", "queued", "done", "error", "aborted"] as const)
		.map((phase) => [phase, count(state, phase)] as const)
		.filter(([, n]) => n > 0)
		.map(([phase, n]) => `${n} ${phase}`);
	const lines = [`Agents: ${totals.join(", ")}`];
	for (const e of state) {
		const parts = [e.profile, e.brief, e.description].filter((p): p is string => !!p);
		const tools = `${e.toolCalls} tool${e.toolCalls === 1 ? "" : "s"}`;
		const elapsed = formatDuration((e.endedAt ?? now) - e.startedAt);
		lines.push(`${PHASE_MARKS[e.phase]} ${e.phase.padEnd(7)} ${[...parts, tools, elapsed].join(SEP)}`);
	}
	return lines;
}
