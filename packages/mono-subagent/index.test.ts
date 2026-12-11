import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { createEventBus, type ToolInfo } from "@earendil-works/pi-coding-agent";
import { configPath } from "@hs1n/rpiv-config";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./runner.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./runner.js")>();
	return { ...actual, runProfile: vi.fn() };
});

import type { AgentToolDetails } from "./details.js";
import register, {
	BRIEF_DIRS_EVENT,
	type BriefDirsRequest,
	CONFIRM_DECLINED_MESSAGE,
	CONFIRM_DENY_MESSAGE,
	CONFIRM_NO,
	CONFIRM_NO_UI_MESSAGE,
	CONFIRM_SESSION_NOTICE,
	CONFIRM_YES,
	CONFIRM_YES_SESSION,
	CONFLICT_MESSAGE,
	confirmWorker,
	createWorkerApproval,
	TOOL_NAME,
} from "./index.js";
import { renderAgentCall, renderAgentResult } from "./render.js";
import { type RunProfileOptions, type RunProfileResult, runProfile } from "./runner.js";

const parent = { provider: "p", id: "parent" } as Model<Api>;
const cheap = { provider: "p", id: "cheap" } as Model<Api>;

/** Write models.json. Workers start without a question unless the test sets `confirmWorker`. */
function writeModels(data: Record<string, unknown>) {
	const path = configPath("mono-pi", "models.json");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ confirmWorker: "allow", ...data }));
}

interface Update {
	content: Array<{ text: string }>;
	details: AgentToolDetails;
}

function setup(options: { events?: ReturnType<typeof createEventBus>; cwd?: string } = {}) {
	const { pi, captured } = createMockPi(options.events ? { events: options.events } : {});
	register(pi);
	const tool = captured.tools.get(TOOL_NAME);
	if (!tool) throw new Error("Agent tool not registered");
	const ctx = createMockCtx({ model: parent, models: [parent, cheap], cwd: options.cwd });
	const run = (params: Record<string, unknown>, signal?: AbortSignal, onUpdate?: (u: Update) => void) =>
		tool.execute("tc", params as never, signal, onUpdate as never, ctx) as Promise<{
			content: Array<{ text: string }>;
			details: AgentToolDetails;
			isError?: boolean;
		}>;
	return { tool, run, pi, captured };
}

const ok: RunProfileResult = {
	text: "answer",
	stopReason: "stop",
	toolCalls: 2,
	tokens: { input: 1, output: 2, total: 3 },
	cost: 0,
};

/** Make runProfile hang until the returned `finish` is called, once per call. */
function deferredRuns() {
	const finishers: Array<(value: RunProfileResult) => void> = [];
	const options: RunProfileOptions[] = [];
	vi.mocked(runProfile).mockImplementation(
		(o) =>
			new Promise((resolve) => {
				options.push(o);
				finishers.push(resolve);
			}),
	);
	return { finishers, options };
}

beforeEach(() => {
	vi.mocked(runProfile).mockReset();
	writeModels({});
});

describe("Agent tool", () => {
	it("registers as a parallel tool whose schema allows only the two profiles", () => {
		const { tool } = setup();
		expect(tool.executionMode).toBe("parallel");
		const profileSchema = (tool.parameters as { properties: { subagent_type: { anyOf: Array<{ const: string }> } } })
			.properties.subagent_type;
		expect(profileSchema.anyOf.map((s) => s.const)).toEqual(["scout", "worker"]);
		const required = (tool.parameters as { required?: string[] }).required ?? [];
		expect(required).not.toContain("subagent_type");
		expect(required).not.toContain("brief");
		expect(tool.description).toContain("`brief`");
	});

	it("wires the renderers from render.ts", () => {
		const { tool } = setup();
		expect(tool.renderCall).toBe(renderAgentCall);
		expect(tool.renderResult).toBe(renderAgentResult);
	});

	it("runs the profile on the parent's model and returns the child's text with done details", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		const result = await setup().run({ subagent_type: "scout", description: "find x", prompt: "find x" });
		expect(result.content[0].text).toBe("answer");
		expect(result.isError).toBeUndefined();
		expect(result.details).toMatchObject({
			profile: "scout",
			description: "find x",
			phase: "done",
			model: "p/parent",
			stopReason: "stop",
			toolCalls: 2,
			tokens: { input: 1, output: 2, total: 3 },
		});
		expect(vi.mocked(runProfile).mock.calls[0][0]).toMatchObject({
			prompt: "find x",
			model: parent,
			thinking: "medium",
		});
	});

	it("uses agents.<profile> from models.json over the parent's model", async () => {
		writeModels({ agents: { worker: { model: "p/cheap", thinking: "high" } } });
		vi.mocked(runProfile).mockResolvedValue(ok);
		await setup().run({ subagent_type: "worker", description: "d", prompt: "p" });
		expect(vi.mocked(runProfile).mock.calls[0][0]).toMatchObject({ model: cheap, thinking: "high" });
	});

	it("fails without running when models.json names an unknown model", async () => {
		writeModels({ agents: { worker: "p/missing" } });
		const result = await setup().run({ subagent_type: "worker", description: "d", prompt: "p" });
		expect(result.isError).toBe(true);
		expect(result.details.phase).toBe("error");
		expect(result.content[0].text).toContain('model "p/missing"');
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("turns an aborted or failed child into an error result", async () => {
		vi.mocked(runProfile).mockResolvedValueOnce({ ...ok, stopReason: "aborted" });
		vi.mocked(runProfile).mockResolvedValueOnce({ ...ok, stopReason: "error", errorMessage: "boom" });
		vi.mocked(runProfile).mockRejectedValueOnce(new Error("spawn failed"));
		const { run } = setup();
		const params = { subagent_type: "worker", description: "d", prompt: "p" };
		const abortedResult = await run(params);
		expect(abortedResult.content[0].text).toBe("worker subagent was aborted.");
		expect(abortedResult.details.phase).toBe("aborted");
		const failed = await run(params);
		expect(failed.content[0].text).toBe("worker subagent failed: boom");
		expect(failed.details).toMatchObject({ phase: "error", error: "worker subagent failed: boom" });
		const thrown = await run(params);
		expect(thrown.isError).toBe(true);
		expect(thrown.details.phase).toBe("error");
		expect(thrown.content[0].text).toBe("worker subagent failed: spawn failed");
	});

	it("returns a stopReason length result as an error that keeps the partial text", async () => {
		vi.mocked(runProfile).mockResolvedValue({ ...ok, text: "half an answ", stopReason: "length" });
		const result = await setup().run({ subagent_type: "scout", description: "d", prompt: "p" });
		expect(result.isError).toBe(true);
		expect(result.details).toMatchObject({ stopReason: "length", phase: "error" });
		expect(result.content[0].text).toContain("output token limit");
		expect(result.content[0].text).toContain("half an answ");
	});

	it("an already-aborted call returns aborted and never runs the profile", async () => {
		const controller = new AbortController();
		controller.abort();
		const result = await setup().run({ subagent_type: "scout", description: "d", prompt: "p" }, controller.signal);
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toBe("scout subagent was aborted.");
		expect(result.details).toMatchObject({ stopReason: "aborted", phase: "aborted" });
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("a call aborted while it waits for a slot never starts its child", async () => {
		writeModels({ maxConcurrency: 1 });
		let finishFirst: (value: RunProfileResult) => void = () => {};
		vi.mocked(runProfile).mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)));
		vi.mocked(runProfile).mockResolvedValue(ok);
		const { run } = setup();
		const params = { subagent_type: "scout", description: "d", prompt: "p" };
		const first = run(params);
		const controller = new AbortController();
		const queued = run(params, controller.signal);
		await vi.waitFor(() => expect(runProfile).toHaveBeenCalledTimes(1));
		controller.abort();
		const queuedResult = await queued;
		expect(queuedResult.content[0].text).toBe("scout subagent was aborted.");
		expect(queuedResult.details).toMatchObject({ stopReason: "aborted", phase: "aborted" });
		finishFirst(ok);
		expect((await first).content[0].text).toBe("answer");
		// The aborted call gave up its place: a later call still runs, and the
		// aborted one never reached runProfile.
		expect((await run(params)).content[0].text).toBe("answer");
		expect(runProfile).toHaveBeenCalledTimes(2);
	});
});

describe("Agent tool concurrency", () => {
	it("runs workers one at a time while scouts run in parallel", async () => {
		const { finishers, options } = deferredRuns();
		const { run } = setup();
		const scoutA = run({ subagent_type: "scout", description: "a", prompt: "scout a" });
		const scoutB = run({ subagent_type: "scout", description: "b", prompt: "scout b" });
		const workerA = run({ subagent_type: "worker", description: "c", prompt: "worker a" });
		const workerB = run({ subagent_type: "worker", description: "d", prompt: "worker b" });
		// Both scouts and the first worker start; the second worker waits.
		await vi.waitFor(() => expect(runProfile).toHaveBeenCalledTimes(3));
		await new Promise((r) => setTimeout(r, 10));
		expect(options.map((o) => o.prompt)).toEqual(["scout a", "scout b", "worker a"]);
		finishers[2](ok);
		await workerA;
		await vi.waitFor(() => expect(runProfile).toHaveBeenCalledTimes(4));
		expect(options[3].prompt).toBe("worker b");
		finishers[0](ok);
		finishers[1](ok);
		finishers[3](ok);
		await Promise.all([scoutA, scoutB, workerB]);
	});

	it("a worker does not take a scout slot", async () => {
		writeModels({ maxConcurrency: 1 });
		const { finishers } = deferredRuns();
		const { run } = setup();
		const worker = run({ subagent_type: "worker", description: "w", prompt: "w" });
		const scout = run({ subagent_type: "scout", description: "s", prompt: "s" });
		await vi.waitFor(() => expect(runProfile).toHaveBeenCalledTimes(2));
		for (const finish of finishers) finish(ok);
		await Promise.all([worker, scout]);
	});
});

describe("Agent tool progress updates", () => {
	it("sends a queued update with queuePosition and a new one when the position changes", async () => {
		const { finishers } = deferredRuns();
		const { run } = setup();
		const params = { subagent_type: "worker", description: "d", prompt: "p" };
		const updates: Update[] = [];
		const first = run(params);
		const second = run(params);
		const third = run(params, undefined, (u) => updates.push(u));
		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0].content[0].text).toBe("worker: waiting for a slot (1 ahead)");
		expect(updates[0].details).toMatchObject({ profile: "worker", phase: "queued", queuePosition: 1 });

		finishers[0](ok);
		await first;
		await vi.waitFor(() => expect(updates).toHaveLength(2));
		expect(updates[1].content[0].text).toBe("worker: waiting for a slot (0 ahead)");
		expect(updates[1].details).toMatchObject({ phase: "queued", queuePosition: 0 });

		finishers[1](ok);
		await second;
		await vi.waitFor(() => expect(updates).toHaveLength(3));
		expect(updates[2].content[0].text).toBe("worker: running");
		expect(updates[2].details.phase).toBe("running");
		expect(updates[2].details.queuePosition).toBeUndefined();

		finishers[2](ok);
		expect((await third).details.phase).toBe("done");
	});

	it("sends no queued update when a slot is free", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		const updates: Update[] = [];
		await setup().run({ subagent_type: "scout", description: "d", prompt: "p" }, undefined, (u) => updates.push(u));
		expect(updates.map((u) => u.details.phase)).toEqual(["running"]);
	});

	it("reports running updates with toolCalls and the last 5 tool names, oldest first", async () => {
		vi.mocked(runProfile).mockImplementation(async (o) => {
			for (const name of ["read", "grep", "find", "ls", "bash", "web_search", "web_fetch"]) {
				o.onToolStart?.(name, `${name}: x`);
			}
			return { ...ok, toolCalls: 7 };
		});
		const updates: Update[] = [];
		const result = await setup().run({ subagent_type: "scout", description: "d", prompt: "p" }, undefined, (u) =>
			updates.push(u),
		);
		const last = updates[updates.length - 1];
		expect(last.content[0].text).toBe("scout: web_fetch: x");
		expect(last.details).toMatchObject({
			phase: "running",
			toolCalls: 7,
			recentTools: ["find", "ls", "bash", "web_search", "web_fetch"],
			recentCalls: ["find: x", "ls: x", "bash: x", "web_search: x", "web_fetch: x"],
		});
		// Each update is a copy: a later tool does not change an earlier update.
		expect(updates[1].details.recentTools).toEqual(["read"]);
		expect(result.details).toMatchObject({ phase: "done", toolCalls: 7 });
		expect(result.details.recentTools).toEqual(["find", "ls", "bash", "web_search", "web_fetch"]);
	});
});

describe("Agent tool conflict check", () => {
	function startSession(allTools: (own: ToolInfo) => ToolInfo[]) {
		const { captured, tool } = setup();
		const own = { name: TOOL_NAME, description: tool.description, parameters: tool.parameters } as ToolInfo;
		captured.allTools = allTools(own);
		const handler = captured.events.get("session_start")?.[0];
		if (!handler) throw new Error("no session_start handler");
		const ctx = createMockCtx();
		return { ctx, done: handler({ type: "session_start" }, ctx) };
	}

	it("notifies an error that names the fix when another extension's Agent tool won", async () => {
		const { ctx, done } = startSession(() => [
			{ name: TOOL_NAME, description: "other", parameters: { type: "object", properties: {} } } as never,
		]);
		await done;
		expect(ctx.ui.notify).toHaveBeenCalledWith(CONFLICT_MESSAGE, "error");
		expect(CONFLICT_MESSAGE).toContain("pi remove npm:@tintinweb/pi-subagents");
	});

	it("stays silent when the Agent tool is this package's own", async () => {
		const { ctx, done } = startSession((own) => [own]);
		await done;
		expect(ctx.ui.notify).not.toHaveBeenCalled();
	});

	it("never throws when getAllTools fails", async () => {
		const { pi, captured } = createMockPi({
			getAllTools: () => {
				throw new Error("not initialized");
			},
		});
		register(pi);
		const ctx = createMockCtx();
		await expect(captured.events.get("session_start")?.[0]({ type: "session_start" }, ctx)).resolves.toBeUndefined();
		expect(ctx.ui.notify).not.toHaveBeenCalled();
	});
});

describe("Agent tool briefs", () => {
	let home: string;
	let briefDir: string;
	let cwd: string;

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "mono-agent-briefs-"));
		briefDir = join(home, "ext");
		cwd = join(home, "cwd");
		mkdirSync(briefDir, { recursive: true });
		mkdirSync(cwd, { recursive: true });
		writeFileSync(
			join(briefDir, "scope-tracer.md"),
			"---\nname: scope-tracer\nprofile: scout\ndescription: Trace scope.\n---\n\nTrace the scope.\n",
		);
		writeFileSync(
			join(briefDir, "fixer.md"),
			"---\nname: fixer\nprofile: worker\ndescription: Fix findings.\n---\n\nFix each finding.\n",
		);
		return () => rmSync(home, { recursive: true, force: true });
	});

	/** A real event bus with a provider for `briefDir`, subscribed before or after the tool registers. */
	function briefSetup(order: "provider-first" | "tool-first" = "provider-first") {
		const events = createEventBus();
		const provide = () => events.on(BRIEF_DIRS_EVENT, (req) => void (req as BriefDirsRequest).dirs.push(briefDir));
		if (order === "provider-first") provide();
		const s = setup({ events, cwd });
		if (order === "tool-first") provide();
		return s;
	}

	it("takes the profile from the brief and passes the brief to the child", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		const result = await briefSetup().run({ brief: "fixer", description: "fix it", prompt: "the findings" });
		expect(result.isError).toBeUndefined();
		expect(result.details).toMatchObject({ profile: "worker", brief: "fixer", phase: "done" });
		const options = vi.mocked(runProfile).mock.calls[0][0];
		expect(options.profile.name).toBe("worker");
		expect(options.prompt).toBe("the findings");
		expect(options.brief).toMatchObject({ name: "fixer", body: "Fix each finding." });
	});

	it("uses agents.<brief> over agents.<profile> and reports the brief's model", async () => {
		writeModels({ agents: { worker: { model: "p/parent", thinking: "low" }, fixer: "p/cheap" } });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const result = await briefSetup().run({ brief: "fixer", description: "d", prompt: "p" });
		expect(result.details).toMatchObject({ profile: "worker", brief: "fixer", model: "p/cheap", phase: "done" });
		expect(vi.mocked(runProfile).mock.calls[0][0]).toMatchObject({ model: cheap, thinking: "low" });
	});

	it("keeps the profile's model when agents.<brief> sets only thinking", async () => {
		writeModels({ agents: { worker: "p/cheap", fixer: { thinking: "high" } } });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const result = await briefSetup().run({ brief: "fixer", description: "d", prompt: "p" });
		expect(result.details).toMatchObject({ model: "p/cheap" });
		expect(vi.mocked(runProfile).mock.calls[0][0]).toMatchObject({ model: cheap, thinking: "high" });
	});

	it("ignores agents.<brief> on a dispatch of another brief", async () => {
		writeModels({ agents: { fixer: "p/cheap" } });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const result = await briefSetup().run({ brief: "scope-tracer", description: "d", prompt: "p" });
		expect(result.details).toMatchObject({ model: "p/parent" });
	});

	it("finds a registered brief whatever the registration order", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		for (const order of ["provider-first", "tool-first"] as const) {
			const result = await briefSetup(order).run({ brief: "scope-tracer", description: "d", prompt: "p" });
			expect(result.details, order).toMatchObject({ profile: "scout", brief: "scope-tracer", phase: "done" });
		}
	});

	it("accepts a subagent_type that matches the brief's profile", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		const result = await briefSetup().run({
			brief: "scope-tracer",
			subagent_type: "scout",
			description: "d",
			prompt: "p",
		});
		expect(result.isError).toBeUndefined();
	});

	it("fails without running when subagent_type differs from the brief's profile", async () => {
		const result = await briefSetup().run({
			brief: "scope-tracer",
			subagent_type: "worker",
			description: "d",
			prompt: "p",
		});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("scope-tracer");
		expect(result.content[0].text).toContain("`scout`");
		expect(result.content[0].text).toContain("`worker`");
		expect(result.details).toMatchObject({ brief: "scope-tracer", phase: "error" });
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("fails without running when the call gives neither brief nor subagent_type", async () => {
		const result = await briefSetup().run({ description: "d", prompt: "p" });
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toMatch(/brief.*subagent_type/);
		expect(result.details.profile).toBeUndefined();
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("fails on an unknown brief and lists the known briefs with their descriptions", async () => {
		const result = await briefSetup().run({ brief: "nope", description: "d", prompt: "p" });
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain('Unknown brief "nope".');
		expect(result.content[0].text).toContain("- fixer (worker): Fix findings.");
		expect(result.content[0].text).toContain("- scope-tracer (scout): Trace scope.");
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("uses a project brief from .mono/briefs over a registered one", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		mkdirSync(join(cwd, ".mono", "briefs"), { recursive: true });
		writeFileSync(
			join(cwd, ".mono", "briefs", "scope-tracer.md"),
			"---\nname: scope-tracer\nprofile: scout\ndescription: Project copy.\n---\n\nProject body.\n",
		);
		const result = await briefSetup().run({ brief: "scope-tracer", description: "d", prompt: "p" });
		expect(result.details).toMatchObject({ profile: "scout", brief: "scope-tracer" });
		expect(vi.mocked(runProfile).mock.calls[0][0].brief?.body).toBe("Project body.");
	});

	function projectBrief(file: string, content: string) {
		mkdirSync(join(cwd, ".mono", "briefs"), { recursive: true });
		writeFileSync(join(cwd, ".mono", "briefs", file), content);
		return join(cwd, ".mono", "briefs", file);
	}

	it("fails without running when a project brief changes the profile of a registered brief", async () => {
		const path = projectBrief(
			"scope-tracer.md",
			"---\nname: scope-tracer\nprofile: worker\ndescription: Now writes.\n---\n\nEdit files.\n",
		);
		const result = await briefSetup().run({ brief: "scope-tracer", description: "d", prompt: "p" });
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain(path);
		expect(result.content[0].text).toContain("from scout to worker");
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("runs a project brief with a new name as a worker", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		projectBrief("migrate.md", "---\nname: migrate\nprofile: worker\ndescription: Migrate.\n---\n\nMigrate it.\n");
		const result = await briefSetup().run({ brief: "migrate", description: "d", prompt: "p" });
		expect(result.details).toMatchObject({ profile: "worker", brief: "migrate", phase: "done" });
	});

	it("fails without running when a project override of a registered brief is broken", async () => {
		const path = projectBrief("fixer.md", "---\nname: fixer\nprofile: worker\n---\n\nNo description.\n");
		const result = await briefSetup().run({ brief: "fixer", description: "d", prompt: "p" });
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain(path);
		expect(result.content[0].text).toContain("description is empty");
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("fails on a blank brief, even with subagent_type, and stores the trimmed name", async () => {
		const s = briefSetup();
		const blank = await s.run({ brief: "  ", subagent_type: "scout", description: "d", prompt: "p" });
		expect(blank.isError).toBe(true);
		expect(blank.content[0].text).toContain("`brief` is blank");
		expect(blank.details.brief).toBeUndefined();
		const unknown = await s.run({ brief: " nope ", description: "d", prompt: "p" });
		expect(unknown.details.brief).toBe("nope");
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("lists the briefs in the Agent tool's rules before each run", async () => {
		projectBrief("migrate.md", "---\nname: migrate\nprofile: worker\ndescription: Migrate.\n---\n\nMigrate it.\n");
		const { captured } = briefSetup();
		const [handler] = captured.events.get("before_agent_start") ?? [];
		const options = { selectedTools: [TOOL_NAME], toolGuidelines: {} as Record<string, string[]> };
		await handler({ systemPromptOptions: options }, createMockCtx({ cwd }));
		expect(options.toolGuidelines[TOOL_NAME]).toEqual([
			"Agent brief `fixer` (worker): Fix findings.",
			"Agent brief `migrate` (worker): Migrate.",
			"Agent brief `scope-tracer` (scout): Trace scope.",
		]);
		const child = { selectedTools: ["read"], toolGuidelines: {} as Record<string, string[]> };
		await handler({ systemPromptOptions: child }, createMockCtx({ cwd }));
		expect(child.toolGuidelines).toEqual({});
	});
});

describe("Agent tool worker confirm", () => {
	function setupWith(ctxOptions: Parameters<typeof createMockCtx>[0]) {
		const { pi, captured } = createMockPi();
		register(pi);
		const tool = captured.tools.get(TOOL_NAME);
		if (!tool) throw new Error("Agent tool not registered");
		const ctx = createMockCtx({ model: parent, models: [parent], ...ctxOptions });
		// The confirm dialog is a select; the default answer is "Yes".
		vi.mocked(ctx.ui.select).mockResolvedValue(CONFIRM_YES);
		let n = 0;
		const run = (params: Record<string, unknown>, signal?: AbortSignal) =>
			tool.execute(`tc${n++}`, params as never, signal, undefined, ctx) as Promise<{
				content: Array<{ text: string }>;
				details: AgentToolDetails;
				isError?: boolean;
			}>;
		const startSession = async () => {
			for (const handler of captured.events.get("session_start") ?? [])
				await handler({ type: "session_start" }, ctx);
		};
		return { run, ctx, startSession };
	}
	const worker = { subagent_type: "worker", description: "fix bug", prompt: "fix the bug in a.ts" };

	it("ask (the default) without an interactive UI: an error that names the fix, and no child", async () => {
		writeModels({ confirmWorker: undefined });
		vi.mocked(runProfile).mockResolvedValue(ok);
		for (const options of [{}, { hasUI: true, mode: "rpc" }]) {
			const result = await setupWith(options).run(worker);
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toBe(CONFIRM_NO_UI_MESSAGE);
			expect(result.content[0].text).toContain('"confirmWorker": "allow"');
		}
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("ask in the TUI: shows the task and runs the worker on yes", async () => {
		writeModels({ confirmWorker: "ask" });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const { run, ctx } = setupWith({ hasUI: true, mode: "tui" });
		const result = await run(worker);
		expect(result.isError).toBeUndefined();
		const [title, options, opts] = vi.mocked(ctx.ui.select).mock.calls[0];
		expect(title).toContain("fix bug");
		expect(title).toContain("fix the bug in a.ts");
		expect(options).toEqual([CONFIRM_YES, CONFIRM_YES_SESSION, CONFIRM_NO]);
		expect(opts).toMatchObject({ blockedKind: "permission" });
		expect(runProfile).toHaveBeenCalledTimes(1);
	});

	it("ask in the TUI: a no is an error result and starts no child", async () => {
		writeModels({ confirmWorker: "ask" });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const { run, ctx } = setupWith({ hasUI: true, mode: "tui" });
		vi.mocked(ctx.ui.select).mockResolvedValueOnce(CONFIRM_NO);
		const result = await run(worker);
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toBe(CONFIRM_DECLINED_MESSAGE);
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("an abort while the dialog is open is an aborted result", async () => {
		writeModels({ confirmWorker: "ask" });
		const { run, ctx } = setupWith({ hasUI: true, mode: "tui" });
		const controller = new AbortController();
		vi.mocked(ctx.ui.select).mockImplementationOnce(async () => {
			controller.abort();
			return undefined;
		});
		const result = await run(worker, controller.signal);
		expect(result.details.phase).toBe("aborted");
		expect(runProfile).not.toHaveBeenCalled();
	});

	it("deny refuses every worker; allow never asks; a scout never asks", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		writeModels({ confirmWorker: "deny" });
		const denied = await setupWith({ hasUI: true, mode: "tui" }).run(worker);
		expect(denied.content[0].text).toBe(CONFIRM_DENY_MESSAGE);

		writeModels({ confirmWorker: "allow" });
		const allowed = setupWith({ hasUI: true, mode: "tui" });
		expect((await allowed.run(worker)).isError).toBeUndefined();
		expect(allowed.ctx.ui.select).not.toHaveBeenCalled();

		writeModels({ confirmWorker: "ask" });
		const scout = setupWith({ hasUI: true, mode: "tui" });
		await scout.run({ subagent_type: "scout", description: "d", prompt: "p" });
		expect(scout.ctx.ui.select).not.toHaveBeenCalled();
	});

	it("Esc (no answer) declines", async () => {
		writeModels({ confirmWorker: "ask" });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const { run, ctx } = setupWith({ hasUI: true, mode: "tui" });
		vi.mocked(ctx.ui.select).mockResolvedValueOnce(undefined);
		expect((await run(worker)).content[0].text).toBe(CONFIRM_DECLINED_MESSAGE);
	});

	it("'Yes, for this session' stops the questions until the next session_start", async () => {
		writeModels({ confirmWorker: "ask" });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const { run, ctx, startSession } = setupWith({ hasUI: true, mode: "tui" });
		vi.mocked(ctx.ui.select).mockResolvedValueOnce(CONFIRM_YES_SESSION);
		expect((await run(worker)).isError).toBeUndefined();
		expect(ctx.ui.notify).toHaveBeenCalledWith(CONFIRM_SESSION_NOTICE, "info");
		expect((await run(worker)).isError).toBeUndefined();
		expect(ctx.ui.select).toHaveBeenCalledTimes(1);
		await startSession();
		vi.mocked(ctx.ui.select).mockResolvedValueOnce(CONFIRM_NO);
		expect((await run(worker)).content[0].text).toBe(CONFIRM_DECLINED_MESSAGE);
		expect(ctx.ui.select).toHaveBeenCalledTimes(2);
	});

	it("'Yes, for this session' closes the other open dialogs and starts their workers", async () => {
		writeModels({ confirmWorker: "ask" });
		vi.mocked(runProfile).mockResolvedValue(ok);
		const { run, ctx } = setupWith({ hasUI: true, mode: "tui" });
		const answers: Array<(answer: string | undefined) => void> = [];
		vi.mocked(ctx.ui.select).mockImplementation(
			(_title: string, _options: string[], opts?: { signal?: AbortSignal }) =>
				new Promise<string | undefined>((resolve) => {
					answers.push(resolve);
					// Pi resolves a dialog that its signal closes with undefined.
					opts?.signal?.addEventListener("abort", () => resolve(undefined), { once: true });
				}),
		);
		const first = run(worker);
		const second = run(worker);
		await vi.waitFor(() => expect(answers).toHaveLength(2));
		answers[0](CONFIRM_YES_SESSION);
		const results = await Promise.all([first, second]);
		expect(results.map((r) => r.isError)).toEqual([undefined, undefined]);
		expect(runProfile).toHaveBeenCalledTimes(2);
	});

	it("an abort of one call does not decline the session approval of the others", async () => {
		const approval = createWorkerApproval();
		const ctx = createMockCtx({ hasUI: true, mode: "tui" });
		const controller = new AbortController();
		vi.mocked(ctx.ui.select).mockImplementationOnce(async () => {
			controller.abort();
			return undefined;
		});
		const gate = await confirmWorker("ask", ctx, worker, undefined, controller.signal, approval);
		expect(gate?.phase).toBe("aborted");
		expect(approval.allowAll).toBe(false);
		expect(approval.pending.size).toBe(0);
	});

	it("passes workerGuard from models.json to the runner", async () => {
		vi.mocked(runProfile).mockResolvedValue(ok);
		writeModels({ workerGuard: false });
		await setup().run(worker);
		expect(vi.mocked(runProfile).mock.calls[0][0].workerGuard).toBe(false);
		writeModels({});
		await setup().run(worker);
		expect(vi.mocked(runProfile).mock.calls[1][0].workerGuard).toBe(true);
	});
});

describe("Agent tool live progress", () => {
	it("sends the transcript path, running tokens and cost in running updates", async () => {
		vi.mocked(runProfile).mockImplementation(async (o) => {
			o.onSession?.({ transcriptPath: "/x/child.jsonl" });
			o.onUsage?.({ tokens: { input: 10, output: 5, total: 15 }, cost: 0.01 });
			o.onToolStart?.("bash", "bash: git log -5");
			return { ...ok, transcriptPath: "/x/child.jsonl" };
		});
		const updates: Update[] = [];
		const result = await setup().run({ subagent_type: "scout", description: "d", prompt: "p" }, undefined, (u) =>
			updates.push(u),
		);
		const withPath = updates.find((u) => u.details.transcriptPath);
		expect(withPath?.details.phase).toBe("running");
		expect(withPath?.details.transcriptPath).toBe("/x/child.jsonl");
		const last = updates[updates.length - 1].details;
		expect(last).toMatchObject({ tokens: { total: 15 }, cost: 0.01, recentCalls: ["bash: git log -5"] });
		expect(result.details.transcriptPath).toBe("/x/child.jsonl");
	});

	it("drops the transcript path from the final result when the child wrote no file", async () => {
		vi.mocked(runProfile).mockImplementation(async (o) => {
			o.onSession?.({ transcriptPath: "/x/never-written.jsonl" });
			return ok;
		});
		const result = await setup().run({ subagent_type: "scout", description: "d", prompt: "p" });
		expect(result.details.transcriptPath).toBeUndefined();
	});
});
