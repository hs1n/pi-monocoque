import type { ExtensionAPI, ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { createGitSnapshot, type GitStatus } from "./git-snapshot.js";
import { EMPTY_SESSION_USAGE, type SessionUsage, sumSessionUsage } from "./session-usage.js";
import { createTurnAccounting, type SessionTotals, type TurnSnapshot } from "./turn-accounting.js";

const SEPARATOR = " · ";
const WIDGET_KEY = "statusline";

interface HeadView {
	marker: string;
	markerColor: ThemeColor;
	state: string;
	stateColor: ThemeColor;
}

const READY_VIEW: HeadView = { marker: "●", markerColor: "accent", state: "Ready", stateColor: "dim" };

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

export default function (pi: ExtensionAPI) {
	let gitStatus: GitStatus | null = null;
	const git = createGitSnapshot({
		execute: (command, args, options) => pi.exec(command, args, options),
	});
	const accounting = createTurnAccounting({ now: Date.now });

	let uiCtx: ExtensionContext | undefined;
	let widgetRegistered = false;
	let tui: TUI | undefined;
	let view: HeadView = READY_VIEW;
	let lastTurn: TurnSnapshot | null = null;

	// Session-cumulative tokens and cost, read from the session entries (the same
	// source as Pi's footer, so the two agree and extension usage entries count).
	let sessionUsage: SessionUsage = EMPTY_SESSION_USAGE;
	let usageKey = "";
	const refreshUsage = (ctx: ExtensionContext | undefined): void => {
		try {
			const manager = ctx?.sessionManager as
				| {
						getEntries?: () => unknown[];
						getEntryCount?: () => number;
						getSessionId?: () => string;
						getLeafId?: () => string | null;
				  }
				| undefined;
			if (typeof manager?.getEntries !== "function") return;
			const count = typeof manager.getEntryCount === "function" ? manager.getEntryCount() : -1;
			const key = [
				typeof manager.getSessionId === "function" ? manager.getSessionId() : "",
				typeof manager.getLeafId === "function" ? manager.getLeafId() : "",
				count,
			].join(":");
			if (count >= 0 && key === usageKey) return;
			sessionUsage = sumSessionUsage(manager.getEntries());
			usageKey = key;
		} catch {
			// best effort: usage never breaks the line
		}
	};

	const renderLines = (theme: Theme | undefined, width: number): string[] => {
		const paint: Paint = theme ? (color, text) => theme.fg(color, text) : (_color, text) => text;
		const sep = paint("dim", SEPARATOR);

		const marker = paint(view.markerColor, view.marker);
		const head = gitStatus ? `${marker} ${formatGitStatus(gitStatus, paint)}` : marker;
		const core = `${head}${gitStatus ? sep : " "}${paint(view.stateColor, view.state)}`;

		refreshUsage(uiCtx);
		const summary = lastTurn ? formatTurnParts(lastTurn, paint).join(sep) : "";
		const totals = formatSessionParts(accounting.sessionTotals(), sessionUsage, paint).join(sep);

		// Drop the ambient session totals before the recent turn summary, then
		// drop the summary, and only truncate when the core alone is too wide.
		const candidates = [
			[core, summary, totals].filter(Boolean).join(sep),
			[core, summary].filter(Boolean).join(sep),
			core,
		];
		for (const line of candidates) {
			if (visibleWidth(line) <= width) return [line];
		}
		return [truncateToWidth(core, width, paint("dim", "…"))];
	};

	const update = (ctx: ExtensionContext): void => {
		// Pi builds a fresh context object per event, so identity cannot mark a
		// session change. Registration is cleared only by `session_shutdown`.
		uiCtx = ctx;
		if (!ctx.ui?.setWidget) return;

		if (!widgetRegistered) {
			ctx.ui.setWidget(
				WIDGET_KEY,
				(widgetTui, factoryTheme) => {
					tui = widgetTui;
					return {
						render: (width: number) => renderLines(uiCtx?.ui.theme ?? factoryTheme, width),
						invalidate: () => {
							// Nothing is cached: the next render reads the live theme and state.
						},
					};
				},
				{ placement: "belowEditor" },
			);
			widgetRegistered = true;
			return;
		}
		tui?.requestRender();
	};

	const refreshGit = async (ctx: ExtensionContext): Promise<void> => {
		gitStatus = await git.refresh(ctx.cwd);
	};

	const showProgress = (ctx: ExtensionContext, state: string, color: ThemeColor = "dim"): void => {
		view = { marker: "●", markerColor: "accent", state, stateColor: color };
		update(ctx);
	};

	pi.on("session_start", async (_e, ctx) => {
		accounting.resetSession();
		lastTurn = null;
		await refreshGit(ctx);
		showProgress(ctx, "Ready");
	});

	pi.on("turn_start", async (_e, ctx) => {
		accounting.startTurn();
		await refreshGit(ctx);
		showProgress(ctx, "Processing…");
	});

	pi.on("tool_execution_start", async (ev, ctx) => {
		const snapshot = accounting.startTool(ev.toolCallId, ev.toolName);
		// A tool event before turn_start leaves the accounting idle: do not draw
		// `Running <name> ×0` over the previous status line.
		if (snapshot.phase === "idle") return;
		showProgress(ctx, `Running ${snapshot.activeToolName ?? ev.toolName} ×${snapshot.toolCount}`, "accent");
	});

	pi.on("tool_execution_end", async (ev, ctx) => {
		const snapshot = accounting.endTool(ev.toolCallId, ev.isError);
		if (snapshot.phase === "idle") return;

		if (snapshot.phase === "tool" && snapshot.activeToolName) {
			showProgress(ctx, `Running ${snapshot.activeToolName} ×${snapshot.toolCount}`, "accent");
			return;
		}
		showProgress(ctx, "Processing…");
	});

	pi.on("turn_end", async (_ev, ctx) => {
		const snapshot = accounting.endTurn();
		await refreshGit(ctx);

		lastTurn = snapshot;
		const failed = snapshot.phase === "error";
		const color: ThemeColor = failed ? "error" : "success";
		view = { marker: failed ? "✗" : "✓", markerColor: color, state: failed ? "Error" : "Done", stateColor: color };
		update(ctx);
	});

	pi.on("session_shutdown", async (_e, ctx) => {
		if (!widgetRegistered) return;
		ctx.ui?.setWidget?.(WIDGET_KEY, undefined);
		widgetRegistered = false;
		tui = undefined;
	});
}
