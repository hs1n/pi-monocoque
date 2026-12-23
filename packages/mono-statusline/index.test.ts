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

function createMockContext(cwd = "/test/dir") {
	const statuses = new Map<string, string>();
	const mockTheme = {
		fg(color: string, text: string) {
			return `[${color}]${text}[/${color}]`;
		},
	};

	return {
		statuses,
		ui: {
			theme: mockTheme,
			setStatus(key: string, text: string | undefined) {
				if (text === undefined) statuses.delete(key);
				else statuses.set(key, text);
			},
		},
		cwd,
	};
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
	});

	test("renders compact session and turn states without duplicating the footer", async () => {
		const ctx = createMockContext("/workspace/project");
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		expect(ctx.statuses.get("statusline")).toBe("[accent]●[/accent] [dim]Ready[/dim]");
		expect(ctx.statuses.get("statusline")).not.toContain("/workspace/project");

		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		expect(ctx.statuses.get("statusline")).toBe("[accent]●[/accent] [dim]Processing…[/dim]");
		expect(ctx.statuses.get("statusline")).not.toContain("/workspace/project");
	});

	test("renders tool names while accounting owns the count", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);

		await mockPi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" }, ctx);
		expect(ctx.statuses.get("statusline")).toContain("Running read ×1");

		await mockPi.emit("tool_execution_start", { toolCallId: "write-1", toolName: "write" }, ctx);
		expect(ctx.statuses.get("statusline")).toContain("Running write ×2");
	});

	test("ignores a tool start while the turn is idle", async () => {
		const ctx = createMockContext();
		await mockPi.emit("session_start", { type: "session_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" }, ctx);
		expect(ctx.statuses.get("statusline")).not.toContain("Running");
		expect(ctx.statuses.get("statusline")).toContain("Ready");
	});

	test("returns to progress after a tool ends and names the remaining tool when one overlaps", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);

		await mockPi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: false }, ctx);
		expect(ctx.statuses.get("statusline")).toContain("Running read ×2");

		await mockPi.emit("tool_execution_end", { toolCallId: "read-1", toolName: "read", isError: false }, ctx);
		expect(ctx.statuses.get("statusline")).not.toContain("Running");
		expect(ctx.statuses.get("statusline")).toContain("Processing…");
	});

	test("renders successful turn statistics from the accounting snapshot", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: false }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		const status = ctx.statuses.get("statusline");
		expect(status).toContain("[success]Done[/success]");
		expect(status).toContain("[muted]1 tool[/muted]");
		expect(status).toContain("0.00s (tools 0.00s)");
		expect(status).toContain("[success]✓[/success]");
	});

	test("renders an error when the accounting snapshot contains a tool error", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("tool_execution_start", { toolCallId: "bash-1", toolName: "bash" }, ctx);
		await mockPi.emit("tool_execution_end", { toolCallId: "bash-1", toolName: "bash", isError: true }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		const status = ctx.statuses.get("statusline");
		expect(status).toContain("[error]Error[/error]");
		expect(status).toContain("[muted]1 tool[/muted]");
		expect(status).toContain("[muted]1 err[/muted]");
		expect(status).toContain("[error]✗[/error]");
	});

	test("omits tool stats from a turn with no tools", async () => {
		const ctx = createMockContext();
		await mockPi.emit("turn_start", { type: "turn_start" }, ctx);
		await mockPi.emit("turn_end", { type: "turn_end" }, ctx);

		const status = ctx.statuses.get("statusline");
		expect(status).toContain("[success]Done[/success] · [muted]0.00s[/muted]");
		expect(status).not.toContain("tool");
	});

	test("keeps Git status in the compact line", async () => {
		mockPi = createMockExtensionAPI("## main...origin/main [ahead 1, behind 2]\n M src/index.ts\n?? notes.md\n");
		statusline(mockPi as any);
		const ctx = createMockContext();

		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.statuses.get("statusline")).toBe("[accent]●[/accent] [muted]main ±2 ↑1 ↓2[/muted] · [dim]Ready[/dim]");
	});

	test("falls back to plain text when the theme is missing", async () => {
		const ctx = createMockContext();
		(ctx.ui as any).theme = undefined;
		await mockPi.emit("session_start", { type: "session_start" }, ctx);

		expect(ctx.statuses.get("statusline")).toBe("● Ready");
	});
});
