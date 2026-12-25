import { visibleWidth } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, test } from "vitest";
import statusline from "./index.js";

type EventHandler = (evObj: any, ctx: any) => unknown;

interface EventHandlers {
	[eventName: string]: EventHandler[];
}

function createMockExtensionAPI(gitOutput = "") {
	const handlers: EventHandlers = {};
	return {
		handlers,
		on(event: string, handler: EventHandler) {
			if (!handlers[event]) handlers[event] = [];
			handlers[event].push(handler);
		},
		async emit(event: string, evObj: any, ctx: any) {
			for (const handler of handlers[event] ?? []) await handler(evObj, ctx);
		},
		async exec() {
			return { stdout: gitOutput, stderr: "", code: gitOutput ? 0 : 128, killed: false };
		},
	};
}

interface WidgetCall {
	key: string;
	content: unknown;
	options?: unknown;
}

interface MockWidgetState {
	calls: WidgetCall[];
	registered: any;
	renderRequests: number;
}

function contextFromState(cwd: string, state: MockWidgetState) {
	const mockTheme = {
		fg(color: string, text: string) {
			return `[${color}]${text}[/${color}]`;
		},
	};
	const tui = {
		requestRender() {
			state.renderRequests += 1;
		},
	};

	return {
		cwd,
		state,
		calls: state.calls,
		renderRequests: () => state.renderRequests,
		ui: {
			theme: mockTheme as any,
			setWidget(key: string, content: unknown, options?: unknown) {
				state.calls.push({ key, content, options });
				state.registered = content;
				// Pi builds the component right away, which gives the widget its TUI handle.
				if (typeof content === "function") content(tui, mockTheme);
			},
		},
		lines(width = 1000, theme: any = mockTheme): string[] {
			if (typeof state.registered !== "function") return [];
			const component = state.registered(tui, theme);
			return [...component.render(width)];
		},
	};
}

function createMockContext(cwd = "/test/dir") {
	return contextFromState(cwd, { calls: [], registered: undefined, renderRequests: 0 });
}

/** A fresh context object for the same session, as Pi emits on every event. */
function nextContext(ctx: ReturnType<typeof createMockContext>, cwd = ctx.cwd) {
	return contextFromState(cwd, ctx.state);
}

describe("statusline extension", () => {
	let mockPi: ReturnType<typeof createMockExtensionAPI>;

	beforeEach(() => {
		mockPi = createMockExtensionAPI();
		statusline(mockPi as any);
	});

	test("registers all lifecycle handlers", () => {
		expect(mockPi.handlers.session_start).toBeDefined();
		expect(mockPi.handlers.turn_start).toBeDefined();
		expect(mockPi.handlers.tool_execution_start).toBeDefined();
		expect(mockPi.handlers.tool_execution_end).toBeDefined();
		expect(mockPi.handlers.turn_end).toBeDefined();
		expect(mockPi.handlers.session_shutdown).toBeDefined();
	});

	test("registers a one-line belowEditor widget and no footer status", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.calls).toHaveLength(1);
		expect(ctx.calls[0].key).toBe("statusline");
		expect(ctx.calls[0].options).toEqual({ placement: "belowEditor" });
		expect(typeof ctx.calls[0].content).toBe("function");
		expect((ctx.ui as any).setStatus).toBeUndefined();

		expect(ctx.lines()).toEqual([
			"[accent]●[/accent] [dim]Ready[/dim][dim] · [/dim][muted]Σ 0 turns[/muted][dim] · [/dim][muted]0 tools[/muted][dim] · [/dim][dim]0.00s[/dim]",
		]);
	});

	test("updates the registered widget in place across fresh context objects", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		const turnCtx = nextContext(ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, turnCtx);
		const toolCtx = nextContext(ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" }, toolCtx);

		expect(ctx.calls).toHaveLength(1);
		expect(ctx.renderRequests()).toBeGreaterThan(0);
		expect(ctx.lines()[0]).toContain("Running read ×1");
	});

	test("renders tool names while accounting owns the count", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);

		await mockPi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" }, ctx);
		expect(ctx.lines()[0]).toContain("Running read ×1");

		await mockPi.emit("tool_execution_start", { toolCallId: "write-1", toolName: "write" }, ctx);
		expect(ctx.lines()[0]).toContain("Running write ×2");
	});

	test("ignores a tool start while the turn is idle", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" }, ctx);
		expect(ctx.lines()[0]).not.toContain("Running");
		expect(ctx.lines()[0]).toContain("Ready");
	});

	test("returns to progress after a tool ends and names the remaining tool when one overlaps", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);

		await mockPi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: false }, ctx);
		expect(ctx.lines()[0]).toContain("Running read ×2");

		await mockPi.emit("tool_execution_end", { toolCallId: "read-1", toolName: "read", isError: false }, ctx);
		expect(ctx.lines()[0]).not.toContain("Running");
		expect(ctx.lines()[0]).toContain("Processing…");
	});

	test("renders the turn summary and session totals on the same line", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: false }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		expect(ctx.lines()).toEqual([
			"[success]✓[/success] [success]Done[/success][dim] · [/dim][muted]1 tool[/muted][dim] · [/dim][dim]0.00s (tools 0.00s)[/dim][dim] · [/dim][muted]Σ 1 turn[/muted][dim] · [/dim][muted]1 tool[/muted][dim] · [/dim][dim]0.00s[/dim]",
		]);
	});

	test("renders an error turn", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: true }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		expect(ctx.lines()).toEqual([
			"[error]✗[/error] [error]Error[/error][dim] · [/dim][muted]1 tool[/muted][dim] · [/dim][error]1 err[/error][dim] · [/dim][dim]0.00s (tools 0.00s)[/dim][dim] · [/dim][muted]Σ 1 turn[/muted][dim] · [/dim][muted]1 tool[/muted][dim] · [/dim][error]1 err[/error][dim] · [/dim][dim]0.00s[/dim]",
		]);
	});

	test("omits tool stats from a turn with no tools", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		expect(ctx.lines()[0]).toBe(
			"[success]✓[/success] [success]Done[/success][dim] · [/dim][dim]0.00s[/dim][dim] · [/dim][muted]Σ 1 turn[/muted][dim] · [/dim][muted]0 tools[/muted][dim] · [/dim][dim]0.00s[/dim]",
		);
	});

	test("accumulates session totals across turns and clears them on session_start", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "read-1", toolName: "read", isError: false }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);
		expect(ctx.lines()[0]).toContain("[muted]Σ 2 turns[/muted]");

		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		expect(ctx.lines()).toEqual([
			"[accent]●[/accent] [dim]Ready[/dim][dim] · [/dim][muted]Σ 0 turns[/muted][dim] · [/dim][muted]0 tools[/muted][dim] · [/dim][dim]0.00s[/dim]",
		]);
	});

	test("keeps Git status in the line", async () => {
		mockPi = createMockExtensionAPI("## main...origin/main [ahead 1, behind 2]\n M src/index.ts\n?? notes.md\n");
		statusline(mockPi as any);
		const ctx = createMockContext();

		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.lines()[0]).toBe(
			"[accent]●[/accent] [muted]main[/muted] [warning]±2[/warning] [dim]↑1[/dim] [dim]↓2[/dim][dim] · [/dim][dim]Ready[/dim][dim] · [/dim][muted]Σ 0 turns[/muted][dim] · [/dim][muted]0 tools[/muted][dim] · [/dim][dim]0.00s[/dim]",
		);
	});

	test("falls back to plain text when no theme is available", async () => {
		const ctx = createMockContext();
		(ctx.ui as any).theme = undefined;
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.lines(1000, null)).toEqual(["● Ready · Σ 0 turns · 0 tools · 0.00s"]);
	});

	test("truncates each line to the render width with an ellipsis", async () => {
		mockPi = createMockExtensionAPI("## feature/a-very-long-branch-name\n M src/index.ts\n");
		statusline(mockPi as any);
		const ctx = createMockContext();
		(ctx.ui as any).theme = undefined;
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		const lines = ctx.lines(10, null);
		expect(lines).toHaveLength(1);
		for (const line of lines) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(10);
			expect(line).toContain("…");
		}
	});

	test("drops the session totals, then the turn summary, before truncating the core", async () => {
		mockPi = createMockExtensionAPI("## main...origin/main [ahead 1, behind 2]\n M src/index.ts\n?? notes.md\n");
		statusline(mockPi as any);
		const ctx = createMockContext();
		(ctx.ui as any).theme = undefined;
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: false }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		expect(ctx.lines(1000, null)[0]).toContain("Σ 1 turn");

		const noTotals = ctx.lines(54, null)[0];
		expect(noTotals).toBe("✓ main ±2 ↑1 ↓2 · Done · 1 tool · 0.00s (tools 0.00s)");

		const coreOnly = ctx.lines(30, null)[0];
		expect(coreOnly).toBe("✓ main ±2 ↑1 ↓2 · Done");

		const clipped = ctx.lines(10, null)[0];
		expect(visibleWidth(clipped)).toBeLessThanOrEqual(10);
		expect(clipped).toContain("…");
	});

	test("truncates a theme-colored line with ANSI codes intact", async () => {
		mockPi = createMockExtensionAPI("## feature/a-very-long-branch-name\n M src/index.ts\n");
		statusline(mockPi as any);
		const ansiTheme = { fg: (_color: string, text: string) => `\x1b[36m${text}\x1b[0m` };
		const ctx = createMockContext();
		(ctx.ui as any).theme = ansiTheme;
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		const [line] = ctx.lines(10, ansiTheme);
		expect(visibleWidth(line)).toBeLessThanOrEqual(10);
		expect(line).toContain("…");
	});

	test("adds the cumulative session tokens and cost from the session entries", async () => {
		const usage = (input: number, output: number, cost: number) => ({
			input,
			output,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: input + output,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
		});
		const entries: unknown[] = [
			{ type: "message", message: { role: "assistant", usage: usage(10, 5, 0.2) } },
			{ type: "usage", kind: "subagent", usage: usage(100, 50, 1.05) },
		];
		const ctx = createMockContext();
		Object.assign(ctx, {
			sessionManager: {
				getEntries: () => entries,
				getEntryCount: () => entries.length,
				getSessionId: () => "s1",
				getLeafId: () => "e1",
			},
		});
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.lines()).toEqual([
			"[accent]●[/accent] [dim]Ready[/dim][dim] · [/dim][muted]Σ 0 turns[/muted][dim] · [/dim][muted]0 tools[/muted][dim] · [/dim][dim]0.00s[/dim][dim] · [/dim][muted]↑110[/muted][dim] · [/dim][muted]↓55[/muted][dim] · [/dim][dim]$1.250[/dim]",
		]);

		// A usage entry appended later (subagent, advisor, goal) is picked up by the next event refresh.
		entries.push({ type: "usage", kind: "advisor", usage: usage(0, 0, 0.5) });
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		expect(ctx.lines()[0]).toContain("[dim]$1.750[/dim]");
	});

	test("keeps the usage total across a resumed or reloaded session and shows none in a fresh one", async () => {
		const entry = {
			type: "message",
			message: { role: "assistant", usage: { input: 2000, output: 0, cost: { total: 0 } } },
		};
		const ctx = createMockContext();
		Object.assign(ctx, {
			sessionManager: {
				getEntries: () => [entry],
				getEntryCount: () => 1,
				getSessionId: () => "resumed",
				getLeafId: () => "e1",
			},
		});
		await mockPi.emit("session_start", { type: "session_start", reason: "resume" }, ctx);
		expect(ctx.lines()[0]).toContain("↑2.0k");

		const fresh = createMockContext();
		Object.assign(fresh, {
			sessionManager: {
				getEntries: () => [],
				getEntryCount: () => 0,
				getSessionId: () => "new-session",
				getLeafId: () => null,
			},
		});
		await mockPi.emit("session_start", { type: "session_start", reason: "new" }, fresh);
		// The widget stays registered on the first context's state and renders the fresh ctx.
		expect(ctx.lines()[0]).not.toContain("↑");
		expect(ctx.lines()[0]).not.toContain("$");
	});

	test("renders when reading the session manager throws", async () => {
		const ctx = createMockContext();
		Object.defineProperty(ctx, "sessionManager", {
			get() {
				throw new Error("session unavailable");
			},
		});
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.lines()).toEqual([
			"[accent]●[/accent] [dim]Ready[/dim][dim] · [/dim][muted]Σ 0 turns[/muted][dim] · [/dim][muted]0 tools[/muted][dim] · [/dim][dim]0.00s[/dim]",
		]);
	});

	test("clears the widget on session_shutdown", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("session_shutdown", { type: "session_shutdown", reason: "reload" }, ctx);

		expect(ctx.calls.at(-1)?.content).toBeUndefined();
		expect(ctx.lines()).toEqual([]);
	});
});
