import { visibleWidth } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, test, vi } from "vitest";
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

		expect(ctx.lines()).toEqual(["[accent]●[/accent] [dim]Ready[/dim][dim] · [/dim][muted]0 turns[/muted]"]);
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

	test("renders the turn summary and session turn count on the same line", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: false }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		expect(ctx.lines()).toEqual([
			"[success]✓[/success] [success]Done[/success][dim] · [/dim][muted]1 tool[/muted][dim] · [/dim][dim]0.0s[/dim][dim] · [/dim][muted]1 turn[/muted]",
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
			"[error]✗[/error] [error]Error[/error][dim] · [/dim][muted]1 tool[/muted][dim] · [/dim][error]1 err[/error][dim] · [/dim][dim]0.0s[/dim][dim] · [/dim][muted]1 turn[/muted]",
		]);
	});

	test("a Git answer that arrives after session_shutdown does not bring the widget back", async () => {
		let answer: (value: { stdout: string; stderr: string; code: number; killed: boolean }) => void = () => {};
		mockPi = createMockExtensionAPI();
		mockPi.exec = () => new Promise((resolve) => (answer = resolve));
		statusline(mockPi as any);
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("session_shutdown", { type: "session_shutdown" }, ctx);
		const calls = ctx.calls.length;
		answer({ stdout: "## main\n", stderr: "", code: 0, killed: false });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(ctx.calls.length).toBe(calls);
		expect(ctx.calls.at(-1)?.content).toBeUndefined();
	});

	test("fails a turn on a provider error and marks an aborted one stopped, with no tool errors", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end", outcome: "error" }, ctx);
		expect(ctx.lines()[0]).toMatch(/^\[error\]✗\[\/error\] \[error\]Error\[\/error\]/);

		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end", outcome: "aborted" }, ctx);
		expect(ctx.lines()[0]).toMatch(/^\[warning\]✗\[\/warning\] \[warning\]Stopped\[\/warning\]/);
	});

	test("sums a run's model turns: a tool error in the first still fails the run", async () => {
		const ctx = createMockContext();
		await mockPi.emit("agent_start", { type: "agent_start" }, ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: true }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);
		// Between model turns the run is still working, not Done.
		expect(ctx.lines()[0]).toContain("Processing…");
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);
		await mockPi.emit("agent_end", { type: "agent_end" }, ctx);
		const line = ctx.lines()[0];
		expect(line).toMatch(/^\[error\]✗\[\/error\] \[error\]Error\[\/error\]/);
		expect(line).toContain("[muted]1 tool[/muted]");
		expect(line).toContain("[error]1 err[/error]");
		expect(line).toContain("[muted]1 turn[/muted]");
	});

	test("a run aborted in any model turn ends Stopped", async () => {
		const ctx = createMockContext();
		await mockPi.emit("agent_start", { type: "agent_start" }, ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end", outcome: "aborted" }, ctx);
		await mockPi.emit("agent_end", { type: "agent_end" }, ctx);
		expect(ctx.lines()[0]).toMatch(/Stopped/);
	});

	test("does not count a turn_end without a turn_start twice", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: true }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end", outcome: "error" }, ctx);
		expect(ctx.lines()[0]).toContain("[muted]1 turn[/muted]");
		expect(ctx.lines()[0]).toContain("[error]1 err[/error]");
	});

	test("strips control characters from a tool name the model sent", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "x-1", toolName: "evil\u001b]0;pwned\u0007\nname" }, ctx);
		expect(ctx.lines()).toHaveLength(1);
		expect(ctx.lines()[0]).toContain("Running evil]0;pwnedname ×1");
		expect(ctx.lines()[0]).not.toMatch(/[\u0000-\u001f]/);
	});

	test("does not hold the turn while Git answers", async () => {
		let answer: (value: { stdout: string; stderr: string; code: number; killed: boolean }) => void = () => {};
		mockPi = createMockExtensionAPI();
		mockPi.exec = () => new Promise((resolve) => (answer = resolve));
		statusline(mockPi as any);
		const ctx = createMockContext();
		let settled = false;
		void mockPi.emit("turn_start", { type: "turn_start" }, ctx).then(() => (settled = true));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(settled).toBe(true);
		expect(ctx.lines()[0]).toContain("Processing…");
		answer({ stdout: "## main\n", stderr: "", code: 0, killed: false });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(ctx.lines()[0]).toContain("main");
	});

	test("omits tool stats from a turn with no tools", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		expect(ctx.lines()[0]).toBe(
			"[success]✓[/success] [success]Done[/success][dim] · [/dim][dim]0.0s[/dim][dim] · [/dim][muted]1 turn[/muted]",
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
		expect(ctx.lines()[0]).toContain("[muted]2 turns[/muted]");

		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		expect(ctx.lines()).toEqual(["[accent]●[/accent] [dim]Ready[/dim][dim] · [/dim][muted]0 turns[/muted]"]);
	});

	test("keeps Git status in the line", async () => {
		mockPi = createMockExtensionAPI("## main...origin/main [ahead 1, behind 2]\n M src/index.ts\n?? notes.md\n");
		statusline(mockPi as any);
		const ctx = createMockContext();

		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.lines()[0]).toBe(
			"[accent]●[/accent] [muted]main[/muted] [warning]±2[/warning] [dim]↑1[/dim] [dim]↓2[/dim][dim] · [/dim][dim]Ready[/dim][dim] · [/dim][muted]0 turns[/muted]",
		);
	});

	test("falls back to plain text when no theme is available", async () => {
		const ctx = createMockContext();
		(ctx.ui as any).theme = undefined;
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.lines(1000, null)).toEqual(["● Ready · 0 turns"]);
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

		expect(ctx.lines(1000, null)[0]).toContain("1 turn");

		const noTotals = ctx.lines(40, null)[0];
		expect(noTotals).toBe("✓ main ±2 ↑1 ↓2 · Done · 1 tool · 0.0s");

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

	test("formats turn time in seconds and minutes", async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(0);
			const pi = createMockExtensionAPI();
			statusline(pi as any);
			const ctx = createMockContext();
			await pi.emit("turn_start", { type: "turn_start" }, ctx);
			vi.setSystemTime(5260);
			await pi.emit("turn_end", { type: "turn_end" }, ctx);
			expect(ctx.lines()[0]).toContain("[dim]5.3s[/dim]");

			await pi.emit("turn_start", { type: "turn_start" }, ctx);
			vi.setSystemTime(5260 + 210_700);
			await pi.emit("turn_end", { type: "turn_end" }, ctx);
			expect(ctx.lines()[0]).toContain("[dim]3m31s[/dim]");
		} finally {
			vi.useRealTimers();
		}
	});

	test("clears the widget on session_shutdown", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("session_shutdown", { type: "session_shutdown", reason: "reload" }, ctx);

		expect(ctx.calls.at(-1)?.content).toBeUndefined();
		expect(ctx.lines()).toEqual([]);
	});

	test("does nothing without a UI, and its shutdown does not touch a widget it never registered", async () => {
		const ctx = { cwd: "/test/dir" };
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);
		await mockPi.emit("session_shutdown", { type: "session_shutdown" }, ctx);

		// A UI that comes later still gets the widget: nothing was marked as registered.
		const uiCtx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, uiCtx);
		expect(uiCtx.calls).toHaveLength(1);
		expect(typeof uiCtx.calls[0].content).toBe("function");
	});

	test("does not clear a widget at shutdown when none was registered", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_shutdown", { type: "session_shutdown" }, ctx);
		expect(ctx.calls).toEqual([]);
	});

	test("ignores a tool end while the turn is idle", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "read-1", toolName: "read", isError: true }, ctx);
		expect(ctx.renderRequests()).toBe(0);
		expect(ctx.lines()[0]).toContain("Ready");
	});
});
