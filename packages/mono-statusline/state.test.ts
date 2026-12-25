import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, test } from "vitest";
import type { GitSnapshotAdapter, GitStatus } from "./git-snapshot.js";
import { EMPTY_SESSION_USAGE, type SessionUsageSource } from "./session-usage.js";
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

function createSessionSource(
	initial: { entries?: unknown[]; sessionId?: string; leafId?: string | null; omitEntryCount?: boolean } = {},
) {
	const state = {
		entries: initial.entries ?? [],
		sessionId: initial.sessionId ?? "s1",
		leafId: initial.leafId === undefined ? "e1" : initial.leafId,
		entryCount: (initial.entries ?? []).length,
		entriesReads: 0,
	};
	const source: SessionUsageSource = {
		getEntries() {
			state.entriesReads += 1;
			return state.entries;
		},
		getSessionId: () => state.sessionId,
		getLeafId: () => state.leafId,
		...(initial.omitEntryCount
			? {}
			: {
					getEntryCount: () => state.entryCount,
				}),
	};
	return {
		state,
		source,
		append(entry: unknown) {
			state.entries.push(entry);
			state.entryCount = state.entries.length;
		},
	};
}

const usage = (input: number, output: number, cost = 0) => ({
	input,
	output,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: input + output,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
});

describe("statusline state", () => {
	test("starts ready and renders zero totals without a usage suffix", async () => {
		const git = createFakeGit();
		const state = createStatuslineState({ git: git.adapter, now: () => 0 });

		await state.sessionStart("/repo");

		expect(git.calls).toEqual(["/repo"]);
		expect(state.snapshot()).toMatchObject({
			view: { marker: "●", state: "Ready" },
			gitStatus: null,
			lastTurn: null,
			totals: { turns: 0, tools: 0, errors: 0, turnElapsedMs: 0 },
			usage: EMPTY_SESSION_USAGE,
		});
		expect(state.renderLines(mockTheme, 1000)).toEqual([
			"[accent]●[/accent] [dim]Ready[/dim][dim] · [/dim][muted]Σ 0 turns[/muted][dim] · [/dim][muted]0 tools[/muted][dim] · [/dim][dim]0.00s[/dim]",
		]);
		expect(state.renderLines(undefined, 1000)).toEqual(["● Ready · Σ 0 turns · 0 tools · 0.00s"]);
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

	test("invalidates the usage cache on a new entry, leaf or session", () => {
		const session = createSessionSource({
			entries: [{ type: "message", message: { role: "assistant", usage: usage(10, 5, 0.2) } }],
			sessionId: "s1",
			leafId: "e1",
		});
		const state = createStatuslineState({
			git: createFakeGit().adapter,
			readSession: () => session.source,
		});

		expect(state.refreshUsage()).toBe(true);
		expect(session.state.entriesReads).toBe(1);
		expect(state.renderLines(undefined, 1000)[0]).toContain("↑10 · ↓5 · $0.200");
		expect(state.refreshUsage()).toBe(false);
		expect(session.state.entriesReads).toBe(1);

		session.append({ type: "usage", kind: "advisor", usage: usage(0, 0, 0.5) });
		expect(state.refreshUsage()).toBe(true);
		expect(session.state.entriesReads).toBe(2);
		expect(state.renderLines(undefined, 1000)[0]).toContain("↑10 · ↓5 · $0.700");

		session.state.leafId = "e2";
		expect(state.refreshUsage()).toBe(true);
		expect(session.state.entriesReads).toBe(3);

		session.state.sessionId = "s2";
		expect(state.refreshUsage()).toBe(true);
		expect(session.state.entriesReads).toBe(4);
	});

	test("recomputes usage when the source has no entry count", () => {
		const session = createSessionSource({ omitEntryCount: true });
		const state = createStatuslineState({
			git: createFakeGit().adapter,
			readSession: () => session.source,
		});

		expect(state.refreshUsage()).toBe(true);
		expect(state.refreshUsage()).toBe(true);
		expect(session.state.entriesReads).toBe(2);
	});

	test("does not read or refresh session entries during render", () => {
		const session = createSessionSource({
			entries: [{ type: "usage", kind: "subagent", usage: usage(100, 50, 1.25) }],
		});
		let sessionReads = 0;
		const state = createStatuslineState({
			git: createFakeGit().adapter,
			readSession: () => {
				sessionReads += 1;
				return session.source;
			},
		});

		expect(state.refreshUsage()).toBe(true);
		expect(sessionReads).toBe(1);
		const entriesReads = session.state.entriesReads;
		const snapshot = state.snapshot();

		expect(state.renderLines(undefined, 1000)).toEqual(renderStatuslineLines(snapshot, undefined, 1000));
		expect(state.renderLines(mockTheme, 1000)).toEqual(renderStatuslineLines(snapshot, mockTheme, 1000));
		expect(sessionReads).toBe(1);
		expect(session.state.entriesReads).toBe(entriesReads);
	});

	test("keeps the last usage when the session source is missing or throws", () => {
		const session = createSessionSource({
			entries: [{ type: "usage", kind: "subagent", usage: usage(100, 50, 1.25) }],
		});
		let mode: "ok" | "missing" | "throw" | "entriesThrow" = "ok";
		const state = createStatuslineState({
			git: createFakeGit().adapter,
			readSession: () => {
				if (mode === "missing") return undefined;
				if (mode === "throw") throw new Error("no session manager");
				if (mode === "entriesThrow") {
					return {
						getEntries: () => {
							throw new Error("file read failed");
						},
						getEntryCount: () => 2,
						getSessionId: () => "s2",
						getLeafId: () => "e1",
					};
				}
				return session.source;
			},
		});

		expect(state.refreshUsage()).toBe(true);
		expect(state.snapshot().usage).toMatchObject({ input: 100, output: 50, cost: 1.25 });

		for (const next of ["missing", "throw", "entriesThrow"] as const) {
			mode = next;
			expect(state.refreshUsage()).toBe(false);
			expect(state.snapshot().usage).toMatchObject({ input: 100, output: 50, cost: 1.25 });
			expect(state.renderLines(undefined, 1000)[0]).toContain("$1.250");
		}
	});

	test("formats zero usage as nothing, cost to three decimals and keeps width tiers", () => {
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
			usage: { ...EMPTY_SESSION_USAGE },
		};

		expect(renderStatuslineLines(base, undefined, 1000)).toEqual([
			"✓ main ±2 ↑1 ↓2 · Done · 1 tool · 2.40s (tools 1.00s) · Σ 1 turn · 1 tool · 2.40s",
		]);

		const spent: StatuslineSnapshot = {
			...base,
			usage: { ...EMPTY_SESSION_USAGE, input: 2000, output: 500, cost: 1.25 },
		};
		expect(renderStatuslineLines(spent, undefined, 1000)[0]).toContain("↑2.0k · ↓500 · $1.250");
		expect(renderStatuslineLines(spent, mockTheme, 1000)[0]).toContain("[dim]$1.250[/dim]");
		expect(renderStatuslineLines(spent, undefined, 54)[0]).toBe(
			"✓ main ±2 ↑1 ↓2 · Done · 1 tool · 2.40s (tools 1.00s)",
		);
		expect(renderStatuslineLines(spent, undefined, 30)[0]).toBe("✓ main ±2 ↑1 ↓2 · Done");
		const clipped = renderStatuslineLines(spent, undefined, 10)[0];
		expect(visibleWidth(clipped)).toBeLessThanOrEqual(10);
		expect(clipped).toContain("…");
	});
});
