import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { configPath } from "@hs1n/rpiv-config";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./runner.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./runner.js")>();
	return { ...actual, runProfile: vi.fn() };
});

import { parseSubagentConfig } from "./config.js";
import type { AgentToolDetails } from "./details.js";
import register, { TOOL_NAME, transcriptTarget } from "./index.js";
import { OVERVIEW_WIDGET_KEY } from "./overview-widget.js";
import { runProfile } from "./runner.js";
import { pruneTranscripts, TRANSCRIPT_RETENTION_MS, transcriptDir } from "./transcripts.js";

const DAY = 24 * 60 * 60 * 1000;
const parent = { provider: "p", id: "parent" } as Model<Api>;

/** Write models.json. Workers start without a question unless the test sets `confirmWorker`. */
function writeModels(data: Record<string, unknown>) {
	const path = configPath("mono-pi", "models.json");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ confirmWorker: "allow", ...data }));
}

function setup(ctxOptions: Parameters<typeof createMockCtx>[0] = {}) {
	const { pi, captured } = createMockPi();
	register(pi);
	const tool = captured.tools.get(TOOL_NAME);
	if (!tool) throw new Error("Agent tool not registered");
	const ctx = createMockCtx({ model: parent, models: [parent], ...ctxOptions });
	const run = (params: Record<string, unknown>) =>
		tool.execute("tc", params as never, undefined, undefined as never, ctx) as Promise<{
			details: AgentToolDetails;
		}>;
	return { run, ctx, captured };
}

const ok = { text: "answer", stopReason: "stop", toolCalls: 1, tokens: { input: 1, output: 1, total: 2 }, cost: 0 };

describe("subagentTranscripts config", () => {
	it("is on by default and off only for an explicit false", () => {
		expect(parseSubagentConfig({}).subagentTranscripts).toBe(true);
		expect(parseSubagentConfig({ subagentTranscripts: "no" }).subagentTranscripts).toBe(true);
		expect(parseSubagentConfig({ subagentTranscripts: false }).subagentTranscripts).toBe(false);
	});
});

describe("transcriptDir", () => {
	it("is <agentDir>/subagents/<parent-session-id> and keeps the id to one safe path segment", () => {
		expect(transcriptDir("/a", "s-1")).toBe(join("/a", "subagents", "s-1"));
		expect(transcriptDir("/a", "../x/y")).toBe(join("/a", "subagents", "__x_y"));
		expect(transcriptDir("/a", "")).toBe(join("/a", "subagents", "unknown-session"));
	});
});

describe("pruneTranscripts", () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "mono-subagent-prune-"));
	});
	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	function file(folder: string, name: string, ageDays: number, now: number): string {
		const path = join(root, folder, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "{}\n");
		const time = new Date(now - ageDays * DAY);
		utimesSync(path, time, time);
		return path;
	}

	it("deletes files older than the retention time, keeps newer ones, and removes empty folders", () => {
		const now = Date.now();
		const old = file("s1", "old.jsonl", 20, now);
		const fresh = file("s1", "fresh.jsonl", 1, now);
		const lone = file("s2", "lone.jsonl", 15, now);
		expect(pruneTranscripts(root, now, TRANSCRIPT_RETENTION_MS)).toBe(2);
		expect(existsSync(old)).toBe(false);
		expect(existsSync(fresh)).toBe(true);
		expect(existsSync(lone)).toBe(false);
		expect(existsSync(join(root, "s2"))).toBe(false);
		expect(existsSync(join(root, "s1"))).toBe(true);
	});

	it("skips symlinks to folders and to files, and keeps their targets", () => {
		const now = Date.now();
		const outside = mkdtempSync(join(tmpdir(), "mono-subagent-outside-"));
		try {
			const target = join(outside, "keep.jsonl");
			writeFileSync(target, "{}\n");
			const time = new Date(now - 20 * DAY);
			utimesSync(target, time, time);
			symlinkSync(outside, join(root, "linked-folder"));
			mkdirSync(join(root, "s1"));
			symlinkSync(target, join(root, "s1", "linked.jsonl"));
			expect(pruneTranscripts(root, now, TRANSCRIPT_RETENTION_MS)).toBe(0);
			expect(existsSync(target)).toBe(true);
			expect(existsSync(join(root, "s1", "linked.jsonl"))).toBe(true);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("returns 0 and never throws when the root does not exist", () => {
		expect(pruneTranscripts(join(root, "missing"), Date.now())).toBe(0);
	});
});

describe("Agent tool observability wiring", () => {
	beforeEach(() => {
		vi.mocked(runProfile).mockReset();
		writeModels({});
	});

	it("passes a transcript dir under the agent dir and puts the transcript path in details", async () => {
		const path = join(getAgentDir(), "subagents", "test-session", "child.jsonl");
		vi.mocked(runProfile).mockResolvedValue({ ...ok, transcriptPath: path });
		const result = await setup().run({ subagent_type: "scout", description: "find x", prompt: "p" });
		const options = vi.mocked(runProfile).mock.calls[0][0];
		expect(options.transcriptDir).toBe(join(getAgentDir(), "subagents", "test-session"));
		expect(options.parentSessionFile).toBe("/tmp/test-session.jsonl");
		expect(result.details.transcriptPath).toBe(path);
	});

	it("subagentTranscripts: false passes no transcript dir", async () => {
		writeModels({ subagentTranscripts: false });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const result = await setup().run({ subagent_type: "scout", description: "find x", prompt: "p" });
		const options = vi.mocked(runProfile).mock.calls[0][0];
		expect(options.transcriptDir).toBeUndefined();
		expect(options.parentSessionFile).toBeUndefined();
		expect(result.details.transcriptPath).toBeUndefined();
	});

	it("shows the dispatch in the TUI widget, and agent_end removes it", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		const { run, ctx, captured } = setup({ hasUI: true, mode: "tui" });
		await run({ subagent_type: "scout", description: "find x", prompt: "p" });
		const setWidget = vi.mocked(ctx.ui.setWidget);
		expect(setWidget.mock.lastCall?.[0]).toBe(OVERVIEW_WIDGET_KEY);
		expect(setWidget.mock.lastCall?.[1]).toEqual([
			"○ Agents: 1 done · 2 tok",
			"└─ ✓ done    scout · find x · 1 tool · 2 tok · 0s",
		]);
		for (const handler of captured.events.get("agent_end") ?? []) await handler({ type: "agent_end" }, ctx);
		expect(setWidget).toHaveBeenLastCalledWith(OVERVIEW_WIDGET_KEY, undefined);
	});

	it("transcriptTarget returns nothing when the parent has no session file", () => {
		const ctx = { sessionManager: { getSessionFile: () => undefined, getSessionId: () => "s" } };
		expect(transcriptTarget(true, ctx as never)).toEqual({});
	});

	it("a resolveTarget throw ends the dispatch with an error result", async () => {
		const { pi, captured } = createMockPi();
		register(pi);
		// A bad brief-dirs reply makes resolveTarget throw.
		(pi.events as { emit: unknown }).emit = (_channel: string, data: { dirs: unknown }) => {
			data.dirs = null;
		};
		const tool = captured.tools.get(TOOL_NAME);
		if (!tool) throw new Error("Agent tool not registered");
		const ctx = createMockCtx({ model: parent, models: [parent] });
		const result = (await tool.execute(
			"tc",
			{ brief: "x", description: "d", prompt: "p" } as never,
			undefined,
			undefined as never,
			ctx,
		)) as {
			details: AgentToolDetails;
			isError?: boolean;
		};
		expect(result.isError).toBe(true);
		expect(result.details.phase).toBe("error");
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("shows no widget without a UI", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		const { run, ctx } = setup({ hasUI: false });
		await run({ subagent_type: "scout", description: "find x", prompt: "p" });
		expect(vi.mocked(ctx.ui.setWidget)).not.toHaveBeenCalled();
	});
});
