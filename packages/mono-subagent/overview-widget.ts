/**
 * overview-widget — show the overview of `Agent` dispatches in the Pi TUI.
 *
 * The widget sits above the editor while dispatches are in flight. A ticker
 * refreshes the elapsed times each second. When each entry has a final phase,
 * the widget stays for a short time and then goes. It also goes when the
 * parent turn ends (`agent_end`).
 *
 * With `onSelect`, the widget is a component and a left click on an entry's
 * lines reports its dispatch id (fullscreen mode routes mouse events; regular
 * mode leaves the mouse to the terminal). Without `onSelect`, or without a
 * mouse, the plain text lines are the same.
 *
 * The controller is a no-op without an interactive TUI: print, json and RPC
 * modes get no widget. No method throws.
 */

import type { ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { makeClickableLines } from "./clickable.js";
import type { AgentToolDetails } from "./details.js";
import { formatOverview, isBatchDone, type OverviewState, reduceOverview } from "./overview.js";

export const OVERVIEW_WIDGET_KEY = "mono-subagent-overview";

/** The time a finished batch stays on screen, in ms. */
export const OVERVIEW_CLEAR_DELAY_MS = 5000;

/** The refresh interval of the elapsed times, in ms. */
export const OVERVIEW_TICK_MS = 1000;

/**
 * True when the context has an interactive TUI. `hasUI` is also true in RPC
 * mode, so check `mode` too. Older hosts have no `mode`: then `hasUI` decides.
 */
export function hasInteractiveUI(ctx: Pick<ExtensionContext, "hasUI"> & { mode?: string }): boolean {
	try {
		if (!ctx?.hasUI) return false;
		return ctx.mode === undefined || ctx.mode === "tui";
	} catch {
		return false;
	}
}

export interface OverviewController {
	/** Record a dispatch update and redraw. A no-op without an interactive TUI. */
	track(ctx: ExtensionContext, id: string, details: Partial<AgentToolDetails> | undefined): void;
	/** Remove all entries and the widget. */
	clear(): void;
	/** `clear()`, and forget the UI. */
	dispose(): void;
	/** The current entries, for tests. */
	state(): OverviewState;
}

export interface OverviewControllerOptions {
	now?: () => number;
	clearDelayMs?: number;
	tickMs?: number;
	/** Called when the user clicks an entry in the widget (fullscreen mouse routing). */
	onSelect?: (ctx: ExtensionContext, id: string) => void;
}

type Timer = ReturnType<typeof setTimeout>;

function unref(timer: Timer): Timer {
	(timer as { unref?: () => void }).unref?.();
	return timer;
}

export function createOverviewController(options: OverviewControllerOptions = {}): OverviewController {
	const now = options.now ?? Date.now;
	const clearDelayMs = options.clearDelayMs ?? OVERVIEW_CLEAR_DELAY_MS;
	const tickMs = options.tickMs ?? OVERVIEW_TICK_MS;
	const onSelect = options.onSelect;
	let state: OverviewState = [];
	let ui: ExtensionUIContext | undefined;
	let lastCtx: ExtensionContext | undefined;
	let ticker: Timer | undefined;
	let clearTimer: Timer | undefined;

	const stopTicker = () => {
		if (ticker) clearInterval(ticker);
		ticker = undefined;
	};
	const stopClearTimer = () => {
		if (clearTimer) clearTimeout(clearTimer);
		clearTimer = undefined;
	};
	const draw = () => {
		try {
			if (!ui) return;
			// Read the theme at each draw, so a theme change shows at the next tick.
			if (state.length === 0) {
				ui.setWidget(OVERVIEW_WIDGET_KEY, undefined);
				return;
			}
			const rendered = formatOverview(state, now(), ui.theme);
			const lines = rendered.map((line) => line.text);
			if (!onSelect) {
				ui.setWidget(OVERVIEW_WIDGET_KEY, lines);
				return;
			}
			const ctx = lastCtx;
			ui.setWidget(OVERVIEW_WIDGET_KEY, () =>
				makeClickableLines(lines, (lineIndex) => {
					const id = rendered[lineIndex]?.dispatchId;
					if (!id || !ctx) return false;
					onSelect(ctx, id);
					return true;
				}),
			);
		} catch {
			// best effort: the overview must never break a dispatch
		}
	};
	const clear = () => {
		stopTicker();
		stopClearTimer();
		const hadEntries = state.length > 0;
		state = [];
		if (hadEntries) draw();
	};

	return {
		track(ctx, id, details) {
			try {
				if (!hasInteractiveUI(ctx)) return;
				ui = ctx.ui;
				lastCtx = ctx;
				stopClearTimer();
				state = reduceOverview(state, { type: "update", id, details: details ?? {}, now: now() });
				draw();
				if (isBatchDone(state)) {
					stopTicker();
					clearTimer = unref(setTimeout(clear, clearDelayMs));
				} else if (!ticker) {
					ticker = unref(setInterval(draw, tickMs));
				}
			} catch {
				// best effort: the overview must never break a dispatch
			}
		},
		clear() {
			try {
				clear();
			} catch {
				// best effort
			}
		},
		dispose() {
			try {
				clear();
			} catch {
				// best effort
			}
			ui = undefined;
			lastCtx = undefined;
		},
		state: () => state,
	};
}
