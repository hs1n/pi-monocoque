import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { GitSnapshotAdapter, GitStatus } from "./git-snapshot.js";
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
}

export interface StatuslineStateOptions {
	git: GitSnapshotAdapter;
	now?: () => number;
}

export interface StatuslineState {
	sessionStart(cwd: string): Promise<void>;
	turnStart(cwd: string): Promise<void>;
	toolStart(toolCallId: string, toolName?: string): boolean;
	toolEnd(toolCallId: string, isError: boolean): boolean;
	turnEnd(cwd: string): Promise<void>;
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

function formatDuration(milliseconds: number): string {
	const tenths = Math.round(Math.max(0, milliseconds) / 100);
	if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
	const totalSeconds = Math.round(milliseconds / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (minutes < 60) return `${minutes}m${seconds}s`;
	return `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

function plural(count: number, one: string, many: string): string {
	return `${count} ${count === 1 ? one : many}`;
}

function formatTurnParts(snapshot: TurnSnapshot, paint: Paint): string[] {
	const parts: string[] = [];
	if (snapshot.toolCount > 0) parts.push(paint("muted", plural(snapshot.toolCount, "tool", "tools")));
	if (snapshot.errorCount > 0) parts.push(paint("error", plural(snapshot.errorCount, "err", "errs")));
	parts.push(paint("dim", formatDuration(snapshot.turnElapsedMs)));
	return parts;
}

/** Session-cumulative turn count. */
function formatSessionParts(totals: SessionTotals, paint: Paint): string[] {
	return [paint("muted", plural(totals.turns, "turn", "turns"))];
}

/** Pure render of one snapshot; reads no session source and mutates no state. */
export function renderStatuslineLines(snapshot: StatuslineSnapshot, theme: Theme | undefined, width: number): string[] {
	const paint: Paint = theme ? (color, text) => theme.fg(color, text) : (_color, text) => text;
	const sep = paint("dim", SEPARATOR);

	const { view, gitStatus, lastTurn, totals } = snapshot;
	const marker = paint(view.markerColor, view.marker);
	const head = gitStatus ? `${marker} ${formatGitStatus(gitStatus, paint)}` : marker;
	const core = `${head}${gitStatus ? sep : " "}${paint(view.stateColor, view.state)}`;

	const summary = lastTurn ? formatTurnParts(lastTurn, paint).join(sep) : "";
	const session = formatSessionParts(totals, paint).join(sep);

	// Drop the session turn count before the last-turn summary, then drop the
	// summary, and only truncate when the core alone is too wide.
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

	const sessionStart = async (cwd: string): Promise<void> => {
		accounting.resetSession();
		lastTurn = null;
		gitStatus = await options.git.refresh(cwd);
		view = READY_VIEW;
	};

	const turnStart = async (cwd: string): Promise<void> => {
		accounting.startTurn();
		gitStatus = await options.git.refresh(cwd);
		view = { marker: "●", markerColor: "accent", state: "Processing…", stateColor: "dim" };
	};

	const toolStart = (toolCallId: string, toolName?: string): boolean => {
		const snapshot = accounting.startTool(toolCallId, toolName);
		// A tool event before turn_start leaves the accounting idle: do not draw
		// `Running <name> ×0` over the previous status line.
		if (snapshot.phase === "idle") return false;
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
	});

	const renderLines = (theme: Theme | undefined, width: number): string[] =>
		renderStatuslineLines(snapshot(), theme, width);

	return { sessionStart, turnStart, toolStart, toolEnd, turnEnd, snapshot, renderLines };
}
