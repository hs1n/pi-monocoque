import { describe, expect, test } from "vitest";
import { createTurnAccounting } from "./turn-accounting.js";

function createFakeClock() {
	let current = 0;
	return {
		now: () => current,
		advance(milliseconds: number) {
			current += milliseconds;
		},
	};
}

describe("turn accounting", () => {
	test("tracks one turn and its tool statistics through a snapshot", () => {
		const clock = createFakeClock();
		const accounting = createTurnAccounting({ now: clock.now });

		expect(accounting.startTurn()).toMatchObject({ phase: "processing", toolCount: 0, activeToolCount: 0 });
		clock.advance(250);
		expect(accounting.startTool("read")).toMatchObject({ phase: "tool", toolCount: 1, activeToolCount: 1 });
		clock.advance(1250);
		expect(accounting.endTool("read", false)).toMatchObject({
			phase: "processing",
			toolCount: 1,
			activeToolCount: 0,
			errorCount: 0,
			toolElapsedMs: 1250,
		});

		clock.advance(500);
		expect(accounting.endTurn()).toEqual({
			phase: "done",
			toolCount: 1,
			activeToolCount: 0,
			errorCount: 0,
			toolElapsedMs: 1250,
			turnElapsedMs: 2000,
		});
	});

	test("names the most recently started active tool and clears it after the last end", () => {
		const clock = createFakeClock();
		const accounting = createTurnAccounting({ now: clock.now });
		accounting.startTurn();

		expect(accounting.startTool("a", "read")).toMatchObject({ activeToolCount: 1, activeToolName: "read" });
		accounting.startTool("b", "bash");
		expect(accounting.endTool("b", false)).toMatchObject({
			phase: "tool",
			activeToolCount: 1,
			activeToolName: "read",
		});
		expect(accounting.endTool("a", false)).toMatchObject({ phase: "processing", activeToolCount: 0 });
		expect(accounting.snapshot().activeToolName).toBeUndefined();
	});

	test("sums independent tool durations when tools overlap", () => {
		const clock = createFakeClock();
		const accounting = createTurnAccounting({ now: clock.now });
		accounting.startTurn();

		accounting.startTool("a");
		clock.advance(100);
		accounting.startTool("b");
		clock.advance(300);
		expect(accounting.endTool("b", false)).toMatchObject({ phase: "tool", activeToolCount: 1 });
		clock.advance(100);
		accounting.endTool("a", false);

		expect(accounting.endTurn()).toMatchObject({
			phase: "done",
			toolCount: 2,
			activeToolCount: 0,
			toolElapsedMs: 800,
		});
	});

	test("records errors and fails soft for unmatched tool events", () => {
		const clock = createFakeClock();
		const accounting = createTurnAccounting({ now: clock.now });
		accounting.startTurn();

		expect(accounting.endTool("missing", true)).toMatchObject({ errorCount: 0, toolElapsedMs: 0 });
		accounting.startTool("known");
		clock.advance(50);
		accounting.endTool("known", true);

		expect(accounting.endTurn()).toMatchObject({ phase: "error", errorCount: 1, toolElapsedMs: 50 });
	});

	test("cleans unfinished tools at turn end", () => {
		const clock = createFakeClock();
		const accounting = createTurnAccounting({ now: clock.now });
		accounting.startTurn();
		accounting.startTool("unfinished");
		clock.advance(100);

		expect(accounting.endTurn()).toMatchObject({
			phase: "done",
			toolCount: 1,
			activeToolCount: 0,
			toolElapsedMs: 0,
		});
		expect(accounting.snapshot().phase).toBe("done");
	});

	test("accumulates session totals across turns and keeps them across startTurn", () => {
		const clock = createFakeClock();
		const accounting = createTurnAccounting({ now: clock.now });

		expect(accounting.sessionTotals()).toEqual({ turns: 0, tools: 0, errors: 0, turnElapsedMs: 0 });

		accounting.startTurn();
		accounting.startTool("a");
		clock.advance(100);
		accounting.endTool("a", false);
		clock.advance(100);
		accounting.endTurn();

		accounting.startTurn();
		accounting.startTool("b");
		accounting.startTool("c");
		clock.advance(50);
		accounting.endTool("b", true);
		accounting.endTool("c", false);
		clock.advance(50);
		accounting.endTurn();

		expect(accounting.sessionTotals()).toEqual({ turns: 2, tools: 3, errors: 1, turnElapsedMs: 300 });
	});

	test("resetSession clears the turn and the session totals", () => {
		const clock = createFakeClock();
		const accounting = createTurnAccounting({ now: clock.now });
		accounting.startTurn();
		accounting.startTool("a");
		clock.advance(100);
		accounting.endTool("a", false);
		accounting.endTurn();

		expect(accounting.resetSession()).toMatchObject({ phase: "idle", toolCount: 0, activeToolCount: 0 });
		expect(accounting.sessionTotals()).toEqual({ turns: 0, tools: 0, errors: 0, turnElapsedMs: 0 });
	});

	test("ignores tool events outside a turn", () => {
		const accounting = createTurnAccounting({ now: () => 100 });

		expect(accounting.startTool("stray")).toMatchObject({
			phase: "idle",
			toolCount: 0,
			activeToolCount: 0,
		});
	});
});
