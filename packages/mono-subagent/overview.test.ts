import { createMockCtx, makeTheme } from "@hs1n/rpiv-test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentToolDetails } from "./details.js";
import { formatOverview, isBatchDone, type OverviewState, overviewLineEntryIds, reduceOverview } from "./overview.js";
import { createOverviewController, hasInteractiveUI, OVERVIEW_WIDGET_KEY } from "./overview-widget.js";

function d(over: Partial<AgentToolDetails>): Partial<AgentToolDetails> {
	return { profile: "scout", description: "find x", phase: "running", toolCalls: 0, ...over };
}

function apply(state: OverviewState, id: string, details: Partial<AgentToolDetails>, now: number): OverviewState {
	return reduceOverview(state, { type: "update", id, details, now });
}

describe("reduceOverview", () => {
	it("adds new ids in order and updates a known id in place, keeping its start time", () => {
		let s: OverviewState = [];
		s = apply(s, "a", d({ phase: "queued" }), 1000);
		s = apply(s, "b", d({ description: "find y" }), 2000);
		s = apply(s, "a", d({ toolCalls: 3 }), 5000);
		expect(s.map((e) => [e.id, e.phase, e.toolCalls, e.startedAt])).toEqual([
			["a", "running", 3, 1000],
			["b", "running", 0, 2000],
		]);
	});

	it("sets endedAt once on a final phase and reports the batch done when all are final", () => {
		let s: OverviewState = [];
		s = apply(s, "a", d({}), 0);
		s = apply(s, "b", d({}), 0);
		s = apply(s, "a", d({ phase: "done" }), 4000);
		expect(isBatchDone(s)).toBe(false);
		s = apply(s, "b", d({ phase: "error" }), 6000);
		s = apply(s, "b", d({ phase: "error" }), 9000);
		expect(isBatchDone(s)).toBe(true);
		expect(s.map((e) => e.endedAt)).toEqual([4000, 6000]);
	});

	it("starts a new batch when a new id arrives after the old batch is done", () => {
		let s: OverviewState = [];
		s = apply(s, "a", d({ phase: "done" }), 0);
		s = apply(s, "b", d({}), 10);
		expect(s.map((e) => e.id)).toEqual(["b"]);
	});

	it("keeps old fields on a partial update and treats an unknown phase as running", () => {
		let s: OverviewState = [];
		s = apply(s, "a", d({}), 0);
		s = apply(s, "a", { phase: "bogus" as never }, 0);
		expect(s[0]).toMatchObject({ profile: "scout", description: "find x", phase: "running" });
	});

	it("a partial update after a final phase keeps that final phase", () => {
		let s: OverviewState = [];
		s = apply(s, "a", d({ phase: "done" }), 100);
		const endedAt = s[0].endedAt;
		s = apply(s, "a", { toolCalls: 3 } as never, 200);
		expect(s[0]).toMatchObject({ phase: "done", endedAt, toolCalls: 3 });
	});

	it("maps each overview line to its entry id", () => {
		let s: OverviewState = [];
		s = apply(s, "a", d({ recentCalls: ["bash: git log"] }), 0);
		s = apply(s, "b", d({ phase: "done" }), 10);
		expect(overviewLineEntryIds(s)).toEqual([undefined, "a", "a", "b"]);
	});

	it("clear empties the state", () => {
		const s = apply([], "a", d({}), 0);
		expect(reduceOverview(s, { type: "clear" })).toEqual([]);
	});
});

describe("formatOverview", () => {
	it("prints a head line and one line per child with mark, profile, description, tools and elapsed", () => {
		let s: OverviewState = [];
		s = apply(s, "a", d({ description: "trace auth", toolCalls: 4 }), 0);
		s = apply(s, "b", d({ phase: "queued", description: "find tests" }), 1000);
		s = apply(s, "c", d({ profile: "worker", description: "fix bug", toolCalls: 1 }), 0);
		s = apply(s, "c", d({ profile: "worker", description: "fix bug", phase: "done", toolCalls: 1 }), 12_000);
		s = apply(s, "e", d({ phase: "aborted" }), 2000);
		expect(formatOverview(s, 65_000)).toEqual([
			"● Agents: 1 running, 1 queued, 1 done, 1 aborted",
			"├─ ▸ running scout · trace auth · 4 tools · 1m 05s",
			"├─ … queued  scout · find tests · 0 tools · 1m 04s",
			"├─ ✓ done    worker · fix bug · 1 tool · 12s",
			"└─ ⊘ aborted scout · find x · 0 tools · 0s",
		]);
	});

	it("prints nothing for an empty state", () => {
		expect(formatOverview([], 0)).toEqual([]);
	});

	it("shows each child's tokens and cost, the batch total, and the latest call of a running child", () => {
		let s: OverviewState = [];
		s = apply(
			s,
			"a",
			d({
				toolCalls: 2,
				recentCalls: ["ls: .", "bash: git log -5"],
				tokens: { input: 0, output: 0, total: 1500 },
				cost: 0.004,
			}),
			0,
		);
		s = apply(s, "b", d({ phase: "done", toolCalls: 1, tokens: { input: 0, output: 0, total: 700 }, cost: 0.02 }), 0);
		expect(formatOverview(s, 3000)).toEqual([
			"● Agents: 1 running, 1 done · 2.2k tok · $0.02",
			"├─ ▸ running scout · find x · 2 tools · 1.5k tok · $0.0040 · 3s",
			"│            → bash: git log -5",
			"└─ ✓ done    scout · find x · 1 tool · 700 tok · $0.02 · 0s",
		]);
	});

	it("colors the head, the phases, the names and the statistics with the theme", () => {
		const tagged = { fg: (color: string, text: string) => `<${color}>${text}</>` };
		let s = apply([], "a", d({ phase: "done", toolCalls: 1 }), 0);
		expect(formatOverview(s, 0, tagged)[0]).toBe("<dim>○ Agents:</> <success>1 done</>");
		s = apply([], "a", d({ recentCalls: ["bash: git log"] }), 0);
		s = apply(s, "b", d({ phase: "error" }), 0);
		expect(formatOverview(s, 0, tagged)).toEqual([
			"<accent>● Agents:</> <warning>1 running</><dim>, </><error>1 error</>",
			"<dim>├─</> <warning>▸ running</> <accent>scout</><dim> · </><text>find x</><dim> · </><dim>0 tools · 0s</>",
			"<dim>│</>            <dim>→</> <muted>bash</><dim>: git log</>",
			"<dim>└─</> <error>✗ error  </> <accent>scout</><dim> · </><muted>find x</><dim> · </><dim>0 tools · 0s</>",
		]);
	});

	it("keeps the latest call and usage across an update that has none, and reads recentTools of older results", () => {
		let s: OverviewState = [];
		s = apply(s, "a", d({ recentTools: ["grep"], tokens: { input: 0, output: 0, total: 10 }, cost: 0.5 }), 0);
		expect(s[0]).toMatchObject({ lastCall: "grep", tokens: 10, cost: 0.5 });
		s = apply(s, "a", { phase: "running" }, 1000);
		expect(s[0]).toMatchObject({ lastCall: "grep", tokens: 10, cost: 0.5 });
	});
});

describe("hasInteractiveUI", () => {
	it("is true only for a TUI context; RPC, print and no-UI contexts get no widget", () => {
		expect(hasInteractiveUI({ hasUI: true, mode: "tui" })).toBe(true);
		expect(hasInteractiveUI({ hasUI: true })).toBe(true);
		expect(hasInteractiveUI({ hasUI: true, mode: "rpc" })).toBe(false);
		expect(hasInteractiveUI({ hasUI: false, mode: "print" })).toBe(false);
		expect(hasInteractiveUI({ hasUI: false })).toBe(false);
	});
});

describe("overview controller", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("is a no-op without a UI and in RPC mode", () => {
		const controller = createOverviewController();
		for (const ctx of [createMockCtx({ hasUI: false }), createMockCtx({ hasUI: true, mode: "rpc" })]) {
			controller.track(ctx, "a", d({}));
			expect(vi.mocked(ctx.ui.setWidget)).not.toHaveBeenCalled();
		}
		expect(controller.state()).toEqual([]);
	});

	it("draws in the TUI, ticks while running, and clears a finished batch after the delay", () => {
		vi.useFakeTimers();
		let clock = 0;
		const controller = createOverviewController({ now: () => clock, clearDelayMs: 5000, tickMs: 1000 });
		const ctx = createMockCtx({ hasUI: true, mode: "tui" });
		const setWidget = vi.mocked(ctx.ui.setWidget);

		controller.track(ctx, "a", d({}));
		expect(setWidget).toHaveBeenLastCalledWith(OVERVIEW_WIDGET_KEY, [
			"● Agents: 1 running",
			"└─ ▸ running scout · find x · 0 tools · 0s",
		]);
		clock = 3000;
		vi.advanceTimersByTime(1000);
		expect(setWidget.mock.lastCall?.[1]).toContain("└─ ▸ running scout · find x · 0 tools · 3s");

		clock = 4000;
		controller.track(ctx, "a", d({ phase: "done", toolCalls: 2 }));
		expect(setWidget.mock.lastCall?.[1]).toContain("└─ ✓ done    scout · find x · 2 tools · 4s");
		const calls = setWidget.mock.calls.length;
		vi.advanceTimersByTime(4999);
		expect(setWidget.mock.calls.length).toBe(calls);
		vi.advanceTimersByTime(1);
		expect(setWidget).toHaveBeenLastCalledWith(OVERVIEW_WIDGET_KEY, undefined);
		expect(controller.state()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("a new batch during the clear delay cancels the old clear timer and restarts the ticker", () => {
		vi.useFakeTimers();
		let clock = 0;
		const controller = createOverviewController({ now: () => clock, clearDelayMs: 5000, tickMs: 1000 });
		const ctx = createMockCtx({ hasUI: true, mode: "tui" });
		controller.track(ctx, "a", d({}));
		controller.track(ctx, "a", d({ phase: "done" }));
		vi.advanceTimersByTime(4000);
		clock = 4000;
		controller.track(ctx, "b", d({}));
		vi.advanceTimersByTime(5000);
		expect(controller.state().map((e) => e.id)).toEqual(["b"]);
		clock = 9000;
		vi.advanceTimersByTime(1000);
		const last = vi.mocked(ctx.ui.setWidget).mock.lastCall?.[1];
		expect(Array.isArray(last) ? last.join("\n") : "").toContain("5s");
		controller.dispose();
	});

	it("draws with the current theme of the UI", () => {
		vi.useFakeTimers();
		const controller = createOverviewController({ now: () => 0 });
		const theme = { fg: (color: string, text: string) => `<${color}>${text}</>` };
		const ctx = createMockCtx({ hasUI: true, mode: "tui", ui: { theme: theme as never } });
		controller.track(ctx, "a", d({}));
		expect(vi.mocked(ctx.ui.setWidget).mock.lastCall?.[1]).toContain("<accent>● Agents:</> <warning>1 running</>");
		controller.dispose();
	});

	it("clear and dispose remove the widget and stop the ticker", () => {
		vi.useFakeTimers();
		const controller = createOverviewController();
		const ctx = createMockCtx({ hasUI: true, mode: "tui" });
		controller.track(ctx, "a", d({}));
		controller.clear();
		expect(vi.mocked(ctx.ui.setWidget)).toHaveBeenLastCalledWith(OVERVIEW_WIDGET_KEY, undefined);
		expect(vi.getTimerCount()).toBe(0);
		controller.track(ctx, "b", d({}));
		controller.dispose();
		expect(controller.state()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("wraps the widget in clickable lines when onSelect is set and reports the clicked entry id", () => {
		vi.useFakeTimers();
		const onSelect = vi.fn();
		const controller = createOverviewController({ now: () => 0, onSelect });
		const ctx = createMockCtx({ hasUI: true, mode: "tui" });
		controller.track(ctx, "a", d({ recentCalls: ["bash: git log"] }));
		controller.track(ctx, "b", d({ phase: "done" }));
		const factory = vi.mocked(ctx.ui.setWidget).mock.lastCall?.[1];
		expect(typeof factory).toBe("function");
		const component = (
			factory as never as (
				t: unknown,
				th: unknown,
			) => {
				render(w: number): string[];
				handleMouse?(event: unknown): unknown;
			}
		)({ requestRender: vi.fn() }, makeTheme());
		const lines = component.render(80);
		const mouse = (y: number, type = "click", button = "left") => ({
			type,
			button,
			x: 0,
			y,
			screenX: 0,
			screenY: y,
			width: 80,
			height: lines.length,
			shift: false,
			alt: false,
			ctrl: false,
		});
		expect(component.handleMouse?.(mouse(0))).toBeUndefined();
		expect(onSelect).not.toHaveBeenCalled();
		component.handleMouse?.(mouse(1));
		expect(onSelect).toHaveBeenLastCalledWith(ctx, "a");
		component.handleMouse?.(mouse(2));
		expect(onSelect).toHaveBeenLastCalledWith(ctx, "a");
		component.handleMouse?.(mouse(3));
		expect(onSelect).toHaveBeenLastCalledWith(ctx, "b");
		component.handleMouse?.(mouse(1, "press"));
		expect(onSelect).toHaveBeenCalledTimes(3);
		controller.dispose();
	});

	it("never throws when the UI throws", () => {
		vi.useFakeTimers();
		const controller = createOverviewController();
		const ctx = createMockCtx({
			hasUI: true,
			mode: "tui",
			ui: {
				setWidget: () => {
					throw new Error("tui gone");
				},
			},
		});
		expect(() => controller.track(ctx, "a", d({}))).not.toThrow();
		expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
		expect(() => controller.clear()).not.toThrow();
	});
});
