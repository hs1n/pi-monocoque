import type { Theme } from "@earendil-works/pi-coding-agent";
import { makeTheme } from "@hs1n/rpiv-test-utils";
import { describe, expect, it, vi } from "vitest";
import type { AgentToolDetails } from "./details.js";
import {
	formatCost,
	formatDuration,
	formatTokens,
	RESULT_PREVIEW_LINE_LIMIT,
	renderAgentCall,
	renderAgentResult,
} from "./render.js";

const theme = makeTheme() as unknown as Theme;
const tagged = makeTheme({ fg: (color: string, text: string) => `<${color}>${text}</${color}>` }) as unknown as Theme;

function details(over: Partial<AgentToolDetails> = {}): AgentToolDetails {
	return {
		profile: "scout",
		description: "trace scope",
		phase: "done",
		model: "anthropic/claude-haiku",
		toolCalls: 7,
		recentTools: [],
		tokens: { input: 8000, output: 400, total: 8400 },
		cost: 0,
		durationMs: 23_000,
		...over,
	};
}

function text(node: unknown): string {
	return (node as { text: string }).text;
}

function result(d: unknown, opts: { partial?: boolean; expanded?: boolean; body?: string; isError?: boolean } = {}) {
	const content = opts.body === undefined ? [] : [{ type: "text", text: opts.body }];
	return text(
		renderAgentResult(
			{ content, details: d } as never,
			{ isPartial: opts.partial ?? false, expanded: opts.expanded ?? false },
			theme,
			{ isError: opts.isError ?? false } as never,
		),
	);
}

describe("formatters", () => {
	it("formats tokens compactly", () => {
		expect(formatTokens(512)).toBe("512 tok");
		expect(formatTokens(8400)).toBe("8.4k tok");
		expect(formatTokens(12_000)).toBe("12k tok");
		expect(formatTokens(999_999)).toBe("1M tok");
		expect(formatTokens(1_250_000)).toBe("1.3M tok");
	});

	it("formats durations", () => {
		expect(formatDuration(23_000)).toBe("23s");
		expect(formatDuration(65_000)).toBe("1m 05s");
		expect(formatDuration(3_720_000)).toBe("1h 02m");
	});

	it("formats cost", () => {
		expect(formatCost(0.0042)).toBe("$0.0042");
		expect(formatCost(0.123)).toBe("$0.12");
	});
});

describe("renderAgentCall", () => {
	const args = { subagent_type: "scout", description: "trace scope", prompt: "Find X.\nThen Y." };

	it("shows profile and description, not the prompt, when collapsed", () => {
		const out = text(renderAgentCall(args, theme, { expanded: false } as never));
		expect(out).toBe("Agent scout · trace scope");
	});

	it("shows the first prompt line dimmed when expanded", () => {
		const out = text(renderAgentCall(args, tagged, { expanded: true } as never));
		expect(out).toContain("<dim>Find X.</dim>");
		expect(out).not.toContain("Then Y.");
	});

	it("survives missing args and context", () => {
		expect(text(renderAgentCall(undefined as never, theme, undefined as never))).toBe("Agent ");
		expect(text(renderAgentCall({ description: "only desc" }, theme, undefined as never))).toBe("Agent only desc");
	});
});

describe("renderAgentResult progress", () => {
	it("queued: shows the queue position", () => {
		const out = result(details({ phase: "queued", queuePosition: 2 }), { partial: true });
		expect(out).toBe("scout · trace scope · waiting for a slot (2 ahead)");
	});

	it("running: shows tool count, elapsed time and the last 5 tools", () => {
		const recentTools = ["ls", "grep", "read", "read", "find", "bash"];
		const out = result(details({ phase: "running", toolCalls: 6, durationMs: 65_000, recentTools }), {
			partial: true,
		});
		expect(out.split("\n")[0]).toBe("scout · trace scope · running · 6 tool calls · 8.4k tok · 1m 05s");
		expect(out).toContain("→ bash");
		expect(out).not.toContain("→ ls");
		expect(out.split("\n")).toHaveLength(6);
	});

	it("running: shows the call summaries, tokens, cost and the transcript path", () => {
		const out = result(
			details({
				phase: "running",
				toolCalls: 2,
				durationMs: 5000,
				recentTools: ["ls", "bash"],
				recentCalls: ["ls: .", "bash: git log -5"],
				cost: 0.12,
				transcriptPath: "/x/child.jsonl",
			}),
			{ partial: true },
		);
		const lines = out.split("\n");
		expect(lines[0]).toBe("scout · trace scope · running · 2 tool calls · 8.4k tok · $0.12 · 5s");
		expect(lines.slice(1)).toEqual(["  → ls: .", "  → bash: git log -5", "  transcript: /x/child.jsonl"]);
	});

	it("partial without details: plain running line", () => {
		expect(result(undefined, { partial: true })).toBe("running");
	});
});

describe("renderAgentResult final", () => {
	it("done, collapsed: one summary line without the child's text", () => {
		const out = result(details({ cost: 0.0123 }), { body: "child answer" });
		expect(out).toBe("✓ scout · trace scope · anthropic/claude-haiku · 7 tool calls · 8.4k tok · $0.01 · 23s");
	});

	it("error in a saved result without a profile: shows the description and the error", () => {
		const d = details({ profile: undefined, phase: "error", error: "No profile." });
		const [first, second] = result(d).split("\n");
		expect(first).toContain("✗ trace scope");
		expect(second).toContain("No profile.");
	});

	it("done: uses the success color and omits zero cost", () => {
		const out = text(
			renderAgentResult(
				{ content: [], details: details() } as never,
				{ isPartial: false, expanded: false },
				tagged,
				{} as never,
			),
		);
		expect(out).toContain("<success>✓</success>");
		expect(out).not.toContain("$");
	});

	it("done, expanded: adds the child's final text", () => {
		const out = result(details(), { expanded: true, body: "line one\nline two" });
		expect(out.split("\n").slice(1)).toEqual(["  line one", "  line two"]);
	});

	it("expanded: shows the transcript path after the text; collapsed: hides it", () => {
		const d = details({ transcriptPath: "/a/subagents/s1/child.jsonl" });
		const out = result(d, { expanded: true, body: "line one" });
		expect(out.split("\n").slice(1)).toEqual(["  line one", "  transcript: /a/subagents/s1/child.jsonl"]);
		expect(result(d, { expanded: false, body: "line one" })).not.toContain("transcript:");
	});

	it("expanded: caps long text", () => {
		const body = Array.from({ length: RESULT_PREVIEW_LINE_LIMIT + 3 }, (_, i) => `l${i}`).join("\n");
		const out = result(details(), { expanded: true, body });
		expect(out).toContain("... 3 more lines");
	});

	it("error: shows the error mark and the error on the next line", () => {
		const out = result(details({ phase: "error", error: "model not found" }));
		const [first, second] = out.split("\n");
		expect(first.startsWith("✗ scout · trace scope")).toBe(true);
		expect(second).toBe("  model not found");
	});

	it("error: collapses a multi-line error to its first line", () => {
		const out = result(details({ phase: "error", error: "stopped at the limit\n\nPartial answer:\nmore" }));
		expect(out).toBe(
			"✗ scout · trace scope · anthropic/claude-haiku · 7 tool calls · 8.4k tok · 23s\n  stopped at the limit",
		);
	});

	it("error, expanded: shows the error body once, not twice", () => {
		const out = result(details({ phase: "error", error: "boom" }), { expanded: true, body: "boom" });
		expect(out.split("\n")).toHaveLength(2);
		expect(out.split("\n")[1]).toBe("  boom");
	});

	it("aborted: shows the aborted mark in the warning color", () => {
		const out = text(
			renderAgentResult(
				{ content: [], details: details({ phase: "aborted" }) } as never,
				{ isPartial: false, expanded: false },
				tagged,
				{} as never,
			),
		);
		expect(out).toContain("<warning>⊘</warning>");
	});
});

describe("renderAgentResult with missing details", () => {
	it("no details: falls back to a plain done line", () => {
		expect(result(undefined, { body: "hello" })).toBe("✓ done");
	});

	it("error result without details: shows the content as the error", () => {
		expect(result(undefined, { body: "boom\nstack", isError: true })).toBe("✗ error\n  boom");
	});

	it("garbage fields: never throws", () => {
		const bad = { phase: "done", tokens: null, recentTools: "x", toolCalls: "7", durationMs: Number.NaN };
		expect(result(bad)).toBe("✓ done");
		expect(result(bad, { partial: true })).toBe("running");
		expect(() => result(42, { expanded: true })).not.toThrow();
		expect(() => renderAgentResult(undefined as never, undefined as never, theme, undefined as never)).not.toThrow();
	});
});

describe("clickable Agent rows", () => {
	const mouse = (type: string, button = "left") => ({
		type,
		button,
		x: 0,
		y: 0,
		screenX: 0,
		screenY: 0,
		width: 80,
		height: 1,
		shift: false,
		alt: false,
		ctrl: false,
	});

	it("opens on a left click of the call row and ignores press, drag and other buttons", () => {
		const onOpen = vi.fn();
		const call = renderAgentCall(
			{ subagent_type: "scout", description: "find x", prompt: "p" },
			theme,
			{ expanded: false } as never,
			onOpen,
		);
		call.handleMouse?.(mouse("click") as never);
		expect(onOpen).toHaveBeenCalledTimes(1);
		call.handleMouse?.(mouse("press") as never);
		call.handleMouse?.(mouse("drag") as never);
		call.handleMouse?.(mouse("click", "right") as never);
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(call.render(80).join("\n")).toContain("find x");
	});

	it("opens on a left click of the result row and stays plain without a handler", () => {
		const onOpen = vi.fn();
		const resultRow = renderAgentResult(
			{ content: [], details: details() } as never,
			{ expanded: false, isPartial: false },
			theme,
			{} as never,
			onOpen,
		);
		resultRow.handleMouse?.(mouse("click") as never);
		expect(onOpen).toHaveBeenCalledTimes(1);
		const plain = renderAgentResult(
			{ content: [], details: details() } as never,
			{ expanded: false, isPartial: false },
			theme,
			{} as never,
		);
		expect(plain.handleMouse).toBeUndefined();
	});
});
