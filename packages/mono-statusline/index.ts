import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { createGitSnapshot } from "./git-snapshot.js";
import { createStatuslineState } from "./state.js";

const WIDGET_KEY = "statusline";

export default function (pi: ExtensionAPI) {
	const git = createGitSnapshot({
		execute: (command, args, options) => pi.exec(command, args, options),
	});

	let uiCtx: ExtensionContext | undefined;
	let widgetRegistered = false;
	let tui: TUI | undefined;
	// Bumped on session_shutdown: a Git refresh that answers later must not
	// register the widget again on a session that has ended.
	let epoch = 0;
	const updateWhenRefreshed = (refreshed: Promise<void>, ctx: ExtensionContext): void => {
		const mine = epoch;
		void refreshed.then(() => {
			if (mine === epoch) update(ctx);
		});
	};

	const state = createStatuslineState({
		git,
		now: Date.now,
	});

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
						render: (width: number) => state.renderLines(uiCtx?.ui.theme ?? factoryTheme, width),
						invalidate: () => {
							// Nothing is cached: the next render reads the live theme and state snapshot.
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

	pi.on("session_start", async (_e, ctx) => {
		uiCtx = ctx;
		await state.sessionStart(ctx.cwd);
		update(ctx);
	});

	// A run spans several model turns; its summary settles on agent_end.
	pi.on("agent_start", async (_e, ctx) => {
		uiCtx = ctx;
		state.runStart();
		update(ctx);
	});

	pi.on("agent_end", async (_e, ctx) => {
		uiCtx = ctx;
		const refreshed = state.runEnd(ctx.cwd);
		update(ctx);
		updateWhenRefreshed(refreshed, ctx);
	});

	// Pi awaits handlers before the turn goes on, so the Git refresh is not
	// awaited here: the line updates now and again when Git answers.
	pi.on("turn_start", async (_e, ctx) => {
		uiCtx = ctx;
		const refreshed = state.turnStart(ctx.cwd);
		update(ctx);
		updateWhenRefreshed(refreshed, ctx);
	});

	pi.on("tool_execution_start", async (ev, ctx) => {
		uiCtx = ctx;
		if (!state.toolStart(ev.toolCallId, ev.toolName)) return;
		update(ctx);
	});

	pi.on("tool_execution_end", async (ev, ctx) => {
		uiCtx = ctx;
		if (!state.toolEnd(ev.toolCallId, ev.isError)) return;
		update(ctx);
	});

	pi.on("turn_end", async (ev, ctx) => {
		uiCtx = ctx;
		const refreshed = state.turnEnd(ctx.cwd, ev.outcome);
		update(ctx);
		updateWhenRefreshed(refreshed, ctx);
	});

	pi.on("session_shutdown", async (_e, ctx) => {
		epoch += 1;
		if (!widgetRegistered) return;
		ctx.ui?.setWidget?.(WIDGET_KEY, undefined);
		widgetRegistered = false;
		tui = undefined;
	});
}
