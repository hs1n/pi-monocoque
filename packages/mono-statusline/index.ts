import type { ExtensionAPI, ExtensionContext, ThemeColor } from "@earendil-works/pi-coding-agent";
import { createGitSnapshot, type GitStatus } from "./git-snapshot.js";
import { createTurnAccounting } from "./turn-accounting.js";

const SEPARATOR = " · ";

interface ActiveTool {
	id: string;
	name: string;
}

function formatGitStatus(status: GitStatus): string {
	const parts = [status.branch];
	if (status.changed > 0) parts.push(`±${status.changed}`);
	if (status.ahead > 0) parts.push(`↑${status.ahead}`);
	if (status.behind > 0) parts.push(`↓${status.behind}`);
	return parts.join(" ");
}

function formatSeconds(milliseconds: number): string {
	return `${(milliseconds / 1000).toFixed(2)}s`;
}

export default function (pi: ExtensionAPI) {
	let gitStatus: GitStatus | null = null;
	let activeTools: ActiveTool[] = [];
	const git = createGitSnapshot({
		execute: (command, args, options) => pi.exec(command, args, options),
	});
	const accounting = createTurnAccounting({ now: Date.now });

	const themeText = (ctx: ExtensionContext, color: ThemeColor, text: string): string =>
		ctx.ui?.theme ? ctx.ui.theme.fg(color, text) : text;

	const render = (ctx: ExtensionContext, marker: string, parts: string[]): string => {
		const head = gitStatus ? `${marker} ${themeText(ctx, "muted", formatGitStatus(gitStatus))}` : marker;
		const tail = parts.filter(Boolean).join(SEPARATOR);
		if (!tail) return head;
		return `${head}${gitStatus ? SEPARATOR : " "}${tail}`;
	};

	const setStatus = (ctx: ExtensionContext, label: string) => {
		ctx.ui?.setStatus("statusline", label);
	};

	const showProgress = (ctx: ExtensionContext, state: string, color: ThemeColor = "dim") => {
		setStatus(ctx, render(ctx, themeText(ctx, "accent", "●"), [themeText(ctx, color, state)]));
	};

	const refreshGit = async (ctx: ExtensionContext): Promise<void> => {
		gitStatus = await git.refresh(ctx.cwd);
	};

	pi.on("session_start", async (_e, ctx) => {
		accounting.reset();
		activeTools = [];
		await refreshGit(ctx);
		showProgress(ctx, "Ready");
	});

	pi.on("turn_start", async (_e, ctx) => {
		accounting.startTurn();
		activeTools = [];
		await refreshGit(ctx);
		showProgress(ctx, "Processing…");
	});

	pi.on("tool_execution_start", async (ev, ctx) => {
		const snapshot = accounting.startTool(ev.toolCallId);
		activeTools.push({ id: ev.toolCallId, name: ev.toolName });
		showProgress(ctx, `Running ${ev.toolName} ×${snapshot.toolCount}`, "accent");
	});

	pi.on("tool_execution_end", async (ev, ctx) => {
		const snapshot = accounting.endTool(ev.toolCallId, ev.isError);
		activeTools = activeTools.filter((tool) => tool.id !== ev.toolCallId);
		if (snapshot.phase === "idle") return;

		const current = activeTools.at(-1);
		if (snapshot.phase === "tool" && current) {
			showProgress(ctx, `Running ${current.name} ×${snapshot.toolCount}`, "accent");
			return;
		}
		showProgress(ctx, "Processing…");
	});

	pi.on("turn_end", async (_ev, ctx) => {
		const snapshot = accounting.endTurn();
		await refreshGit(ctx);

		const failed = snapshot.phase === "error";
		const color: ThemeColor = failed ? "error" : "success";
		const parts = [themeText(ctx, color, failed ? "Error" : "Done")];

		if (snapshot.toolCount > 0) {
			const label = snapshot.toolCount === 1 ? "tool" : "tools";
			parts.push(themeText(ctx, "muted", `${snapshot.toolCount} ${label}`));
		}
		if (snapshot.errorCount > 0) {
			const label = snapshot.errorCount === 1 ? "err" : "errs";
			parts.push(themeText(ctx, "muted", `${snapshot.errorCount} ${label}`));
		}

		const timing = formatSeconds(snapshot.turnElapsedMs);
		const toolTiming = snapshot.toolCount > 0 ? ` (tools ${formatSeconds(snapshot.toolElapsedMs)})` : "";
		parts.push(themeText(ctx, "muted", `${timing}${toolTiming}`));

		const marker = themeText(ctx, color, failed ? "✗" : "✓");
		setStatus(ctx, render(ctx, marker, parts));
	});
}
