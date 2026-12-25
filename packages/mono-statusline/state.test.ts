import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, test } from "vitest";
import type { GitSnapshotAdapter, GitStatus } from "./git-snapshot.js";
import { createStatuslineState, renderStatuslineLines, type StatuslineSnapshot } from "./state.js";

const mockTheme = {
	fg(color: string, text: string) {
		return `[${color}]${text}[/${color}]`;
	},
} as unknown as Theme;

function createFakeClock(start = 0) {
	let current = start;
	return {
		now: () => current,
		advance(milliseconds: number) {
			current += milliseconds;
		},
	};
}

function createFakeGit(initial: GitStatus | null = null) {
	let status = initial;
	const calls: string[] = [];
	const adapter: GitSnapshotAdapter = {
		async refresh(cwd) {
			calls.push(cwd);
			return status;
		},
	};
	return {
		adapter,
		calls,
		setStatus(next: GitStatus | null) {
			status = next;
		},
	};
}

describe("statusline state", () => {
	test("starts ready and renders the session turn count", async () => {
		const git = createFakeGit();
		const state = createStatuslineState({ git: git.adapter, now: () => 0 });

		await state.sessionStart("/repo");

		expect(git.calls).toEqual(["/repo"]);
		expect(state.snapshot()).toMatchObject({
			view: { marker: "●", state: "Ready" },
			gitStatus: null,
			lastTurn: null,
			totals: { turns: 0, tools: 0, errors: 0, turnElapsedMs: 0 },
		});
		expect(state.renderLines(mockTheme, 1000)).toEqual([
			"[accent]●[/accent] [dim]Ready[/dim][dim] · [/dim][muted]0 turns[/muted]",
		]);
		expect(state.renderLines(undefined, 1000)).toEqual(["● Ready · 0 turns"]);
	});

	test("drives turn and tool transitions through the state interface", async () => {
		const clock = createFakeClock();
		const git = createFakeGit({ branch: "main", changed: 2, ahead: 1, behind: 2 });
		const state = createStatuslineState({ git: git.adapter, now: clock.now });

		await state.sessionStart("/repo");
		expect(state.snapshot().gitStatus).toEqual({ branch: "main", changed: 2, ahead: 1, behind: 2 });

		await state.turnStart("/repo");
		expect(state.snapshot().view.state).toBe("Processing…");

		expect(state.toolStart("read-1", "read")).toBe(true);
		expect(state.renderLines(undefined, 1000)[0]).toContain("Running read ×1");
		expect(state.toolStart("bash-1", "bash")).toBe(true);
		expect(state.toolEnd("bash-1", false)).toBe(true);
		expect(state.renderLines(undefined, 1000)[0]).toContain("Running read ×2");
		expect(state.toolEnd("read-1", false)).toBe(true);
		expect(state.renderLines(undefined, 1000)[0]).toContain("Processing…");

		clock.advance(500);
		await state.turnEnd("/repo");
		const snapshot = state.snapshot();
		expect(snapshot.view).toMatchObject({ marker: "✓", state: "Done" });
		expect(snapshot.lastTurn).toMatchObject({
			phase: "done",
			toolCount: 2,
			errorCount: 0,
			turnElapsedMs: 500,
		});
		expect(snapshot.totals).toEqual({ turns: 1, tools: 2, errors: 0, turnElapsedMs: 500 });
	});

	test("records an error turn and resets totals and last turn on session_start", async () => {
		const state = createStatuslineState({ git: createFakeGit().adapter, now: () => 0 });

		await state.sessionStart("/repo");
		await state.turnStart("/repo");
		expect(state.toolStart("bash-1", "bash")).toBe(true);
		expect(state.toolEnd("bash-1", true)).toBe(true);
		await state.turnEnd("/repo");

		expect(state.snapshot().view).toMatchObject({ marker: "✗", state: "Error" });
		expect(state.snapshot().totals).toMatchObject({ turns: 1, tools: 1, errors: 1 });

		await state.sessionStart("/repo");
		expect(state.snapshot().lastTurn).toBeNull();
		expect(state.snapshot().view.state).toBe("Ready");
		expect(state.snapshot().totals).toEqual({ turns: 0, tools: 0, errors: 0, turnElapsedMs: 0 });
	});

	test("ignores idle tool events and leaves the view alone", async () => {
		const state = createStatuslineState({ git: createFakeGit().adapter });

		await state.sessionStart("/repo");
		expect(state.toolStart("stray", "read")).toBe(false);
		expect(state.toolEnd("stray", false)).toBe(false);
		expect(state.snapshot().view.state).toBe("Ready");
	});

	test("formats turn time as seconds under a minute and as minutes above", async () => {
		const clock = createFakeClock();
		const state = createStatuslineState({ git: createFakeGit().adapter, now: clock.now });

		await state.turnStart("/repo");
		clock.advance(5260);
		await state.turnEnd("/repo");
		expect(state.renderLines(undefined, 1000)[0]).toContain("5.3s");

		await state.turnStart("/repo");
		clock.advance(210_700);
		await state.turnEnd("/repo");
		expect(state.renderLines(undefined, 1000)[0]).toContain("3m31s");
	});

	test("renders the turn summary and session turn count with width tiers", () => {
		const base: StatuslineSnapshot = {
			view: { marker: "✓", markerColor: "success", state: "Done", stateColor: "success" },
			gitStatus: { branch: "main", changed: 2, ahead: 1, behind: 2 },
			lastTurn: {
				phase: "done",
				toolCount: 1,
				activeToolCount: 0,
				errorCount: 0,
				toolElapsedMs: 1000,
				turnElapsedMs: 2400,
			},
			totals: { turns: 1, tools: 1, errors: 0, turnElapsedMs: 2400 },
		};

		expect(renderStatuslineLines(base, undefined, 1000)).toEqual(["✓ main ±2 ↑1 ↓2 · Done · 1 tool · 2.4s · 1 turn"]);
		expect(renderStatuslineLines(base, mockTheme, 1000)[0]).toContain("[muted]1 turn[/muted]");
		expect(renderStatuslineLines(base, undefined, 40)[0]).toBe("✓ main ±2 ↑1 ↓2 · Done · 1 tool · 2.4s");
		expect(renderStatuslineLines(base, undefined, 30)[0]).toBe("✓ main ±2 ↑1 ↓2 · Done");
		const clipped = renderStatuslineLines(base, undefined, 10)[0];
		expect(visibleWidth(clipped)).toBeLessThanOrEqual(10);
		expect(clipped).toContain("…");
	});
});
