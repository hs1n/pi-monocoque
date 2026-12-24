/**
 * overview-widget — show the overview of `Agent` dispatches in the Pi TUI.
 *
 * The widget sits above the editor while dispatches are in flight. A ticker
 * refreshes the elapsed times each second. When each entry has a final phase,
 * the widget stays for a short time and then goes. It also goes when the
 * parent turn ends (`agent_end`).
 *
 * The widget is plain text; `/subagents` is the only way to open the detail
 * overlay.
 *
 * The controller is a no-op without an interactive TUI: print, json and RPC
 * modes get no widget. No method throws.
 */

import type { ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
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
export function hasInteractiveUI(ctx: { hasUI?: boolean; mode?: string }): boolean {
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
	let state: OverviewState = [];
	let ui: ExtensionUIContext | undefined;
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
			ui.setWidget(OVERVIEW_WIDGET_KEY, formatOverview(state, now(), ui.theme));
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
		},
		state: () => state,
	};
}
