import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { GitSnapshotAdapter, GitStatus } from "./git-snapshot.js";
import { EMPTY_SESSION_USAGE, type SessionUsage, type SessionUsageSource, sumSessionUsage } from "./session-usage.js";
import { createTurnAccounting, type SessionTotals, type TurnSnapshot } from "./turn-accounting.js";

const SEPARATOR = " · ";

export interface HeadView {
	marker: string;
	markerColor: ThemeColor;
	state: string;
	stateColor: ThemeColor;
}

const READY_VIEW: HeadView = { marker: "●", markerColor: "accent", state: "Ready", stateColor: "dim" };

export interface StatuslineSnapshot {
	view: HeadView;
	gitStatus: GitStatus | null;
	lastTurn: TurnSnapshot | null;
	totals: SessionTotals;
	usage: SessionUsage;
}

export interface StatuslineStateOptions {
	git: GitSnapshotAdapter;
	now?: () => number;
	readSession?: () => SessionUsageSource | undefined;
}

export interface StatuslineState {
	sessionStart(cwd: string): Promise<void>;
	turnStart(cwd: string): Promise<void>;
	toolStart(toolCallId: string, toolName?: string): boolean;
	toolEnd(toolCallId: string, isError: boolean): boolean;
	turnEnd(cwd: string): Promise<void>;
	refreshUsage(): boolean;
	snapshot(): StatuslineSnapshot;
	renderLines(theme: Theme | undefined, width: number): string[];
}

type Paint = (color: ThemeColor, text: string) => string;

function formatGitStatus(status: GitStatus, paint: Paint): string {
	const parts = [paint("muted", status.branch)];
	if (status.changed > 0) parts.push(paint("warning", `±${status.changed}`));
	if (status.ahead > 0) parts.push(paint("dim", `↑${status.ahead}`));
	if (status.behind > 0) parts.push(paint("dim", `↓${status.behind}`));
	return parts.join(" ");
}

function formatSeconds(milliseconds: number): string {
	return `${(milliseconds / 1000).toFixed(2)}s`;
}

function plural(count: number, one: string, many: string): string {
	return `${count} ${count === 1 ? one : many}`;
}

function formatTurnParts(snapshot: TurnSnapshot, paint: Paint): string[] {
	const parts: string[] = [];
	if (snapshot.toolCount > 0) parts.push(paint("muted", plural(snapshot.toolCount, "tool", "tools")));
	if (snapshot.errorCount > 0) parts.push(paint("error", plural(snapshot.errorCount, "err", "errs")));
	const toolTiming = snapshot.toolCount > 0 ? ` (tools ${formatSeconds(snapshot.toolElapsedMs)})` : "";
	parts.push(paint("dim", `${formatSeconds(snapshot.turnElapsedMs)}${toolTiming}`));
	return parts;
}

/** Token counts the way Pi's footer prints them: 1234 → 1.2k, 1234567 → 1.23M. */
function formatCount(count: number): string {
	if (count < 1000) return String(count);
	if (count < 1_000_000) return `${(count / 1000).toFixed(1)}k`;
	return `${(count / 1_000_000).toFixed(2)}M`;
}

/** Session-cumulative tokens and cost; empty when the session spent nothing. */
function formatUsageParts(usage: SessionUsage, paint: Paint): string[] {
	const parts: string[] = [];
	if (usage.input > 0) parts.push(paint("muted", `↑${formatCount(usage.input)}`));
	if (usage.output > 0) parts.push(paint("muted", `↓${formatCount(usage.output)}`));
	if (usage.cost > 0) parts.push(paint("dim", `$${usage.cost.toFixed(3)}`));
	return parts;
}

function formatSessionParts(totals: SessionTotals, usage: SessionUsage, paint: Paint): string[] {
	const parts = [
		paint("muted", `Σ ${plural(totals.turns, "turn", "turns")}`),
		paint("muted", plural(totals.tools, "tool", "tools")),
	];
	if (totals.errors > 0) parts.push(paint("error", plural(totals.errors, "err", "errs")));
	parts.push(paint("dim", formatSeconds(totals.turnElapsedMs)));
	parts.push(...formatUsageParts(usage, paint));
	return parts;
}

/** Pure render of one snapshot; reads no session source and mutates no state. */
export function renderStatuslineLines(snapshot: StatuslineSnapshot, theme: Theme | undefined, width: number): string[] {
	const paint: Paint = theme ? (color, text) => theme.fg(color, text) : (_color, text) => text;
	const sep = paint("dim", SEPARATOR);

	const { view, gitStatus, lastTurn, totals, usage } = snapshot;
	const marker = paint(view.markerColor, view.marker);
	const head = gitStatus ? `${marker} ${formatGitStatus(gitStatus, paint)}` : marker;
	const core = `${head}${gitStatus ? sep : " "}${paint(view.stateColor, view.state)}`;

	const summary = lastTurn ? formatTurnParts(lastTurn, paint).join(sep) : "";
	const session = formatSessionParts(totals, usage, paint).join(sep);

	// Drop the ambient session totals before the recent turn summary, then
	// drop the summary, and only truncate when the core alone is too wide.
	const candidates = [
		[core, summary, session].filter(Boolean).join(sep),
		[core, summary].filter(Boolean).join(sep),
		core,
	];
	for (const line of candidates) {
		if (visibleWidth(line) <= width) return [line];
	}
	return [truncateToWidth(core, width, paint("dim", "…"))];
}

export function createStatuslineState(options: StatuslineStateOptions): StatuslineState {
	const accounting = createTurnAccounting({ now: options.now ?? Date.now });
	let gitStatus: GitStatus | null = null;
	let view: HeadView = READY_VIEW;
	let lastTurn: TurnSnapshot | null = null;

	// Session-cumulative tokens and cost, read from the session entries (the same
	// source as Pi's footer, so the two agree and extension usage entries count).
	let sessionUsage: SessionUsage = { ...EMPTY_SESSION_USAGE };
	let usageKey = "";

	const refreshUsage = (): boolean => {
		try {
			const source = options.readSession?.();
			if (!source) return false;
			const count = typeof source.getEntryCount === "function" ? source.getEntryCount() : -1;
			const key = [
				typeof source.getSessionId === "function" ? source.getSessionId() : "",
				typeof source.getLeafId === "function" ? (source.getLeafId() ?? "") : "",
				count,
			].join(":");
			if (count >= 0 && key === usageKey) return false;
			sessionUsage = sumSessionUsage(source.getEntries());
			usageKey = key;
			return true;
		} catch {
			// best effort: usage never breaks the line
			return false;
		}
	};

	const sessionStart = async (cwd: string): Promise<void> => {
		accounting.resetSession();
		lastTurn = null;
		refreshUsage();
		gitStatus = await options.git.refresh(cwd);
		view = READY_VIEW;
	};

	const turnStart = async (cwd: string): Promise<void> => {
		accounting.startTurn();
		refreshUsage();
		gitStatus = await options.git.refresh(cwd);
		view = { marker: "●", markerColor: "accent", state: "Processing…", stateColor: "dim" };
	};

	const toolStart = (toolCallId: string, toolName?: string): boolean => {
		const snapshot = accounting.startTool(toolCallId, toolName);
		// A tool event before turn_start leaves the accounting idle: do not draw
		// `Running <name> ×0` over the previous status line.
		if (snapshot.phase === "idle") return false;
		refreshUsage();
		view = {
			marker: "●",
			markerColor: "accent",
			state: `Running ${snapshot.activeToolName ?? toolName} ×${snapshot.toolCount}`,
			stateColor: "accent",
		};
		return true;
	};

	const toolEnd = (toolCallId: string, isError: boolean): boolean => {
		const snapshot = accounting.endTool(toolCallId, isError);
		if (snapshot.phase === "idle") return false;
		refreshUsage();
		if (snapshot.phase === "tool" && snapshot.activeToolName) {
			view = {
				marker: "●",
				markerColor: "accent",
				state: `Running ${snapshot.activeToolName} ×${snapshot.toolCount}`,
				stateColor: "accent",
			};
			return true;
		}
		view = { marker: "●", markerColor: "accent", state: "Processing…", stateColor: "dim" };
		return true;
	};

	const turnEnd = async (cwd: string): Promise<void> => {
		const snapshot = accounting.endTurn();
		refreshUsage();
		gitStatus = await options.git.refresh(cwd);

		lastTurn = snapshot;
		const failed = snapshot.phase === "error";
		const color: ThemeColor = failed ? "error" : "success";
		view = { marker: failed ? "✗" : "✓", markerColor: color, state: failed ? "Error" : "Done", stateColor: color };
	};

	const snapshot = (): StatuslineSnapshot => ({
		view: { ...view },
		gitStatus: gitStatus ? { ...gitStatus } : null,
		lastTurn: lastTurn ? { ...lastTurn } : null,
		totals: accounting.sessionTotals(),
		usage: { ...sessionUsage },
	});

	const renderLines = (theme: Theme | undefined, width: number): string[] =>
		renderStatuslineLines(snapshot(), theme, width);

	return { sessionStart, turnStart, toolStart, toolEnd, turnEnd, refreshUsage, snapshot, renderLines };
}
