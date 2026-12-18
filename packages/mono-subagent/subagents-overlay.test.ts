import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createMockCtx, makeTheme } from "@hs1n/rpiv-test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentToolDetails } from "./details.js";
import {
	createDispatchStore,
	createSubagentsOverlay,
	type DispatchStore,
	openSubagentsOverlay,
	readTranscriptTail,
	SUBAGENTS_COMMAND,
	type SubagentsOverlayOptions,
	transcriptEntryLines,
} from "./subagents-overlay.js";

const theme = makeTheme() as unknown as Theme;

const dirs: string[] = [];

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "mono-subagent-overlay-"));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	vi.useRealTimers();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function details(over: Partial<AgentToolDetails> = {}): AgentToolDetails {
	return {
		profile: "scout",
		description: "trace auth",
		phase: "running",
		toolCalls: 2,
		recentTools: ["bash"],
		recentCalls: ["bash: git log -5"],
		tokens: { input: 100, output: 50, total: 150 },
		cost: 0.001,
		durationMs: 4000,
		...over,
	};
}

function keybindings() {
	const keys: Record<string, string> = {
		"tui.select.up": "up",
		"tui.select.down": "down",
		"tui.select.cancel": "escape",
	};
	return { matches: (data: string, action: string) => keys[action] === data };
}

function overlay(store: DispatchStore, extra: Partial<SubagentsOverlayOptions> = {}) {
	const tui = { requestRender: vi.fn(), terminal: { rows: 30 } };
	const done = vi.fn();
	const component = createSubagentsOverlay({
		store,
		tui: tui as never,
		theme,
		keybindings: keybindings() as never,
		done,
		now: () => 5000,
		refreshMs: 1000,
		...extra,
	});
	return { component, tui, done };
}

function message(message: unknown) {
	return { type: "message", id: "m", parentId: null, timestamp: "t", message };
}

describe("createDispatchStore", () => {
	it("merges partial updates, keeps the start time and fixes endedAt on a final phase", () => {
		const store = createDispatchStore();
		store.record("a", details({ phase: "queued", recentCalls: ["bash: a"] }), 1000);
		store.record("a", { phase: "running", toolCalls: 3, recentCalls: ["bash: a", "read: x"] }, 2000);
		store.record("a", { phase: "done", transcriptPath: "/tmp/a.jsonl" }, 4000);
		store.record("a", { toolCalls: 4 }, 9000);
		const entries = store.entries();
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			id: "a",
			startedAt: 1000,
			updatedAt: 9000,
			endedAt: 4000,
			details: {
				description: "trace auth",
				phase: "done",
				toolCalls: 4,
				recentCalls: ["bash: a", "read: x"],
				transcriptPath: "/tmp/a.jsonl",
			},
		});
	});

	it("snapshots arrays, clears optional fields when an update deletes them, and clear empties the store", () => {
		const store = createDispatchStore();
		const calls = ["bash: a"];
		store.record("a", details({ recentCalls: calls, transcriptPath: "/tmp/a.jsonl" }), 0);
		calls.push("read: changed");
		expect(store.entries()[0]?.details.recentCalls).toEqual(["bash: a"]);
		store.record("a", { transcriptPath: undefined as never }, 100);
		expect(store.entries()[0]?.details.transcriptPath).toBeUndefined();
		store.record("b", details(), 200);
		expect(store.entries().map((e) => e.id)).toEqual(["a", "b"]);
		expect(store.has("a")).toBe(true);
		expect(store.has("missing")).toBe(false);
		store.clear();
		expect(store.entries()).toEqual([]);
		expect(store.has("a")).toBe(false);
	});
});

describe("transcript tail", () => {
	it("turns JSONL entries into readable lines and skips headers, thinking, unknown roles and bad lines", () => {
		const chunk = [
			JSON.stringify({ type: "session", version: 3, id: "s", timestamp: "t", cwd: "/" }),
			"{not json",
			JSON.stringify(message({ role: "system", content: "" })),
			JSON.stringify(message({ role: "user", content: "find x" })),
			JSON.stringify(
				message({
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "hmm" },
						{ type: "text", text: "line one\nline two" },
						{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "git log -5" } },
					],
				}),
			),
			JSON.stringify(message({ role: "toolResult", toolName: "bash", content: [{ type: "text", text: "out" }] })),
			JSON.stringify(
				message({ role: "toolResult", toolName: "read", content: [{ type: "text", text: "nope" }], isError: true }),
			),
		].join("\n");
		expect(transcriptEntryLines(chunk)).toEqual([
			"user: find x",
			"assistant: line one",
			"  line two",
			"→ bash: git log -5",
			"← bash: out",
			"← read ✗: nope",
		]);
	});

	it("reads only the tail of a file, ignores a partial last line and handles a missing file", () => {
		const file = join(tempDir(), "child.jsonl");
		const lines = [
			JSON.stringify(message({ role: "assistant", content: [{ type: "text", text: "first" }] })),
			JSON.stringify(message({ role: "assistant", content: [{ type: "text", text: "second" }] })),
			JSON.stringify(message({ role: "assistant", content: [{ type: "text", text: "third" }] })),
		];
		writeFileSync(file, `${lines.join("\n")}\n{"type":"message","message":{"role":"assis`);
		expect(readTranscriptTail(file, 2)).toEqual(["assistant: second", "assistant: third"]);
		expect(readTranscriptTail(join(tempDir(), "missing.jsonl"))).toEqual([]);
	});

	it("drops the partial first line when reading a byte window from the middle of the file", () => {
		const file = join(tempDir(), "child.jsonl");
		const first = JSON.stringify(message({ role: "assistant", content: [{ type: "text", text: "x".repeat(200) }] }));
		const second = JSON.stringify(message({ role: "assistant", content: [{ type: "text", text: "tail" }] }));
		writeFileSync(file, `${first}\n${second}\n`);
		const windowBytes = Buffer.byteLength(second) + 10;
		expect(readTranscriptTail(file, 10, windowBytes)).toEqual(["assistant: tail"]);
	});
});

describe("createSubagentsOverlay", () => {
	it("renders the dispatch list, the selected status and the transcript tail inside a box", () => {
		const file = join(tempDir(), "child.jsonl");
		writeFileSync(
			file,
			`${JSON.stringify(message({ role: "assistant", content: [{ type: "text", text: "hello child" }] }))}\n`,
		);
		const store = createDispatchStore();
		store.record("a", details({ phase: "running", transcriptPath: file }), 1000);
		store.record("b", details({ description: "find tests", phase: "queued", queuePosition: 1 }), 2000);
		const { component } = overlay(store);
		const lines = component.render(100);
		const output = lines.join("\n");
		expect(output).toContain("Subagents");
		expect(output).toContain("trace auth");
		expect(output).toContain("find tests");
		expect(output).toContain("bash: git log -5");
		expect(output).toContain("assistant: hello child");
		expect(output).toContain("1/2");
		for (const line of lines) expect(visibleWidth(line)).toBe(100);
		component.dispose();
	});

	it("moves the selection with the select keys, wraps and closes once on cancel", () => {
		const store = createDispatchStore();
		store.record("a", details({ description: "first" }), 0);
		store.record("b", details({ description: "second", transcriptPath: undefined }), 0);
		const { component, tui, done } = overlay(store);
		component.handleInput?.("down");
		expect(component.render(100).join("\n")).toContain("2/2");
		component.handleInput?.("down");
		expect(component.render(100).join("\n")).toContain("1/2");
		component.handleInput?.("up");
		expect(component.render(100).join("\n")).toContain("2/2");
		expect(component.render(100).join("\n")).toContain("Transcript: (no transcript file)");
		expect(tui.requestRender).toHaveBeenCalled();
		component.handleInput?.("escape");
		component.handleInput?.("escape");
		expect(done).toHaveBeenCalledTimes(1);
		component.dispose();
	});

	it("selects the dispatch named by selectedId when the overlay opens", () => {
		const store = createDispatchStore();
		store.record("a", details({ description: "first" }), 0);
		store.record("b", details({ description: "second" }), 0);
		const { component } = overlay(store, { selectedId: "a" });
		const output = component.render(100).join("\n");
		expect(output).toContain("1/2");
		expect(output).toContain("first");
		component.dispose();
	});

	it("shows an empty state and stops refreshing after dispose", () => {
		vi.useFakeTimers();
		const store = createDispatchStore();
		const { component, tui } = overlay(store);
		expect(component.render(100).join("\n")).toContain("No Agent dispatches in this session.");
		vi.advanceTimersByTime(2500);
		const ticks = tui.requestRender.mock.calls.length;
		expect(ticks).toBeGreaterThanOrEqual(2);
		component.dispose();
		vi.advanceTimersByTime(3000);
		expect(tui.requestRender.mock.calls.length).toBe(ticks);
	});
});

describe("openSubagentsOverlay", () => {
	it("notifies instead of opening in a non-TUI mode", async () => {
		const custom = vi.fn();
		const ctx = createMockCtx({ hasUI: true, mode: "rpc", ui: { custom } });
		await openSubagentsOverlay(ctx, createDispatchStore());
		expect(custom).not.toHaveBeenCalled();
		expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining(`/${SUBAGENTS_COMMAND}`), "error");
	});

	it("opens a centered overlay and notifies when custom() throws", async () => {
		const store = createDispatchStore();
		store.record("a", details(), 0);
		const rendered: string[] = [];
		const custom = vi.fn(async (factory: never, options?: { overlay?: boolean; overlayOptions?: unknown }) => {
			expect(options?.overlay).toBe(true);
			expect(options?.overlayOptions).toMatchObject({ anchor: "center" });
			const tui = { requestRender: vi.fn(), terminal: { rows: 30 } };
			const component = (
				factory as never as (
					t: unknown,
					th: unknown,
					k: unknown,
					d: unknown,
				) => {
					render(w: number): string[];
					dispose(): void;
				}
			)(tui, theme, keybindings(), vi.fn());
			rendered.push(...component.render(100));
			component.dispose();
			return undefined;
		});
		const ctx = createMockCtx({ hasUI: true, mode: "tui", ui: { custom: custom as never } });
		await openSubagentsOverlay(ctx, store);
		expect(custom).toHaveBeenCalledTimes(1);
		expect(rendered.join("\n")).toContain("trace auth");

		const failing = createMockCtx({
			hasUI: true,
			mode: "tui",
			ui: {
				custom: vi.fn(async () => {
					throw new Error("boom");
				}) as never,
			},
		});
		await openSubagentsOverlay(failing, store);
		expect(failing.ui.notify).toHaveBeenCalledWith(expect.stringContaining("boom"), "error");
	});
});
