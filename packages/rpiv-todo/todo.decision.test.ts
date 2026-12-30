import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionUIContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { SETTLE_DELAY_MS, turnScheduler } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi, createMockUI } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import registerTodo from "./index.js";
import { replayFromBranch } from "./state/replay.js";
import { hasOpenDecision, selectOpenDecisions, selectOverlayLayout } from "./state/selectors.js";
import type { TaskState } from "./state/state.js";
import { applyTaskMutation } from "./state/state-reducer.js";
import {
	__resetState,
	getTodos,
	registerTodosCommand,
	registerTodoTool,
	setActiveRenderSession,
	TOOL_NAME,
	TRIAGE_MESSAGE_TYPE,
	TRIAGE_SKIP,
	TRIAGE_TYPE_ANSWER,
	triageMessage,
} from "./todo.js";
import { TodoOverlay } from "./todo-overlay.js";
import { buildToolResult } from "./tool/response-envelope.js";
import { STATE_ENTRY_TYPE, type Task } from "./tool/types.js";
import { formatSessionReminder, REMINDER_MAX_TASKS, REMINDER_MESSAGE_TYPE } from "./view/reminder.js";

const CONFIG_PATH = join(process.env.HOME ?? "", ".config", "mono-todo", "config.json");

const empty = (): TaskState => ({ tasks: [], nextId: 1 });

/** Apply a list of mutations, failing the test on any error op. */
function build(...steps: Array<[Parameters<typeof applyTaskMutation>[1], Record<string, unknown>]>): TaskState {
	let state = empty();
	for (const [action, params] of steps) {
		const result = applyTaskMutation(state, action, params);
		if (result.op.kind === "error") throw new Error(result.op.message);
		state = result.state;
	}
	return state;
}

function errorOf(state: TaskState, action: Parameters<typeof applyTaskMutation>[1], params: Record<string, unknown>) {
	const { op } = applyTaskMutation(state, action, params);
	return op.kind === "error" ? op.message : "";
}

describe("decision — reducer", () => {
	it("creates a task with a trimmed question and de-duplicated options", () => {
		const state = build([
			"create",
			{
				subject: "Pick DB",
				decision: "  Postgres or SQLite?  ",
				decisionOptions: [" Postgres", "SQLite", "Postgres"],
			},
		]);
		expect(state.tasks[0].decision).toEqual({ question: "Postgres or SQLite?", options: ["Postgres", "SQLite"] });
		expect(hasOpenDecision(state.tasks[0])).toBe(true);
	});

	it("rejects options without a question, an empty option, and an answer on create", () => {
		expect(errorOf(empty(), "create", { subject: "x", decisionOptions: ["a"] })).toBe(
			"decisionOptions needs a decision",
		);
		expect(errorOf(empty(), "create", { subject: "x", decision: "q", decisionOptions: ["a", " "] })).toContain(
			"empty",
		);
		expect(errorOf(empty(), "create", { subject: "x", decision: "q", answer: "a" })).toBe(
			"answer is for update only",
		);
	});

	it("records an answer, which closes the decision and allows completion", () => {
		const open = build(["create", { subject: "Pick DB", decision: "Which?" }]);
		expect(errorOf(open, "update", { id: 1, status: "completed" })).toContain("waits for the user's decision");
		const answered = applyTaskMutation(open, "update", { id: 1, answer: " Postgres " });
		expect(answered.op).toMatchObject({ kind: "update", changed: true });
		expect(answered.state.tasks[0].decision).toEqual({ question: "Which?", answer: "Postgres" });
		expect(hasOpenDecision(answered.state.tasks[0])).toBe(false);
		expect(applyTaskMutation(answered.state, "update", { id: 1, status: "completed" }).op.kind).toBe("update");
	});

	it("allows an answer and completion in one update", () => {
		const open = build(["create", { subject: "Pick DB", decision: "Which?" }]);
		const { state } = applyTaskMutation(open, "update", { id: 1, answer: "SQLite", status: "completed" });
		expect(state.tasks[0]).toMatchObject({ status: "completed", decision: { answer: "SQLite" } });
	});

	it("replaces the question (dropping answer and old options) and removes it with an empty string", () => {
		const state = build(
			["create", { subject: "Pick DB", decision: "Which?", decisionOptions: ["a", "b"] }],
			["update", { id: 1, answer: "a" }],
			["update", { id: 1, decision: "Which version?" }],
		);
		expect(state.tasks[0].decision).toEqual({ question: "Which version?" });
		const removed = applyTaskMutation(state, "update", { id: 1, decision: "" }).state;
		expect(removed.tasks[0].decision).toBeUndefined();
	});

	it("rejects an answer or options on a task without a decision, and an empty answer", () => {
		const plain = build(["create", { subject: "x" }]);
		expect(errorOf(plain, "update", { id: 1, answer: "a" })).toBe("answer needs a decision on the task");
		expect(errorOf(plain, "update", { id: 1, decisionOptions: ["a"] })).toBe("decisionOptions needs a decision");
		const open = build(["create", { subject: "x", decision: "q" }]);
		expect(errorOf(open, "update", { id: 1, answer: "  " })).toBe("answer is empty");
	});

	it("reports No change when the same decision is re-sent, and keeps its answer and options", () => {
		const open = build(["create", { subject: "x", decision: "q" }]);
		expect(applyTaskMutation(open, "update", { id: 1, decision: "q" }).op).toMatchObject({ changed: false });
		const answered = build(
			["create", { subject: "x", decision: "q", decisionOptions: ["a", "b"] }],
			["update", { id: 1, answer: "a" }],
		);
		const resent = applyTaskMutation(answered, "update", { id: 1, decision: " q " });
		expect(resent.op).toMatchObject({ changed: false });
		expect(resent.state.tasks[0].decision).toEqual({ question: "q", options: ["a", "b"], answer: "a" });
	});

	it("rejects an open decision on a completed task, but keeps an answered one", () => {
		const done = build(["create", { subject: "x" }], ["update", { id: 1, status: "completed" }]);
		expect(errorOf(done, "update", { id: 1, decision: "q" })).toBe(
			"#1 is completed; a completed task cannot wait for a decision",
		);
		const decided = build(
			["create", { subject: "x", decision: "q" }],
			["update", { id: 1, answer: "a", status: "completed" }],
		);
		expect(applyTaskMutation(decided, "update", { id: 1, subject: "y" }).op.kind).toBe("update");
	});
});

describe("decision — selectors and layout", () => {
	const t = (id: number, extra: Partial<Task> = {}): Task => ({ id, subject: `t${id}`, status: "pending", ...extra });

	it("lists open decisions, not answered, completed or deleted ones", () => {
		const state: TaskState = {
			tasks: [
				t(1, { decision: { question: "q" } }),
				t(2, { decision: { question: "q", answer: "a" } }),
				t(3, { status: "deleted", decision: { question: "q" } }),
				t(4, { status: "in_progress", decision: { question: "q" } }),
			],
			nextId: 5,
		};
		expect(selectOpenDecisions(state).map((x) => x.id)).toEqual([1, 4]);
	});

	it("keeps open decisions visible when the overlay truncates", () => {
		const tasks = [1, 2, 3, 4, 5, 6].map((id) => t(id, id === 6 ? { decision: { question: "q" } } : {}));
		const layout = selectOverlayLayout({ tasks, nextId: 7 }, 4);
		expect(layout.visible.map((x) => x.id)).toEqual([1, 2, 6]);
		expect(layout.truncatedTail).toBe(3);
	});
});

describe("decision — envelope", () => {
	it("marks list, get and create output", () => {
		const r1 = applyTaskMutation(empty(), "create", {
			subject: "Pick DB",
			decision: "Which?",
			decisionOptions: ["a"],
		});
		expect(buildToolResult("create", {}, r1.state, r1.op).content[0]).toMatchObject({
			text: "Created #1: Pick DB (pending, needs user decision)",
		});
		const list = applyTaskMutation(r1.state, "list", {});
		expect((buildToolResult("list", {}, r1.state, list.op).content[0] as { text: string }).text).toBe(
			"[pending] #1 Pick DB ! needs user decision: Which?",
		);
		const get = applyTaskMutation(r1.state, "get", { id: 1 });
		const text = (buildToolResult("get", {}, r1.state, get.op).content[0] as { text: string }).text;
		expect(text).toContain("  decision: Which?");
		expect(text).toContain("  options: a");
		expect(text).toContain("waiting for the user");
		const answered = applyTaskMutation(r1.state, "update", { id: 1, answer: "a" });
		const after = applyTaskMutation(answered.state, "list", {});
		expect((buildToolResult("list", {}, answered.state, after.op).content[0] as { text: string }).text).toContain(
			"(decided: a)",
		);
	});
});

describe("decision — replay", () => {
	it("restores decisions from a state entry", () => {
		const state = build(["create", { subject: "Pick DB", decision: "Which?" }], ["update", { id: 1, answer: "a" }]);
		const details = buildToolResult("update", {}, state, {
			kind: "update",
			id: 1,
			fromStatus: "pending",
			toStatus: "pending",
			changed: true,
		}).details;
		const replayed = replayFromBranch({
			sessionManager: { getBranch: () => [{ type: "custom", customType: STATE_ENTRY_TYPE, data: details }] },
		});
		expect(replayed.tasks[0].decision).toEqual({ question: "Which?", answer: "a" });
	});
});

describe("session reminder", () => {
	it("is absent for an empty or finished list", () => {
		expect(formatSessionReminder(empty())).toBeUndefined();
		const done = build(["create", { subject: "x" }], ["update", { id: 1, status: "completed" }]);
		expect(formatSessionReminder(done)).toBeUndefined();
	});

	it("lists open tasks and flags decisions", () => {
		const state = build(
			["create", { subject: "Write tests" }],
			["update", { id: 1, status: "in_progress", activeForm: "writing tests" }],
			["create", { subject: "Pick DB", decision: "Which?" }],
		);
		const text = formatSessionReminder(state) ?? "";
		expect(text).toContain("[in_progress] #1 Write tests (writing tests)");
		expect(text).toContain("! #2 Pick DB — waits for the user: Which?");
		expect(text).toContain("do not decide them yourself");
	});

	it("caps the list", () => {
		const steps = Array.from(
			{ length: REMINDER_MAX_TASKS + 3 },
			(_, i) =>
				["create", { subject: `t${i}` }] as [Parameters<typeof applyTaskMutation>[1], Record<string, unknown>],
		);
		expect(formatSessionReminder(build(...steps))).toContain("… and 3 more");
	});
});

describe("/todos triage", () => {
	function setup() {
		const { pi, captured } = createMockPi();
		const onChange = vi.fn(async () => {});
		registerTodoTool(pi);
		registerTodosCommand(pi, onChange);
		const tool = captured.tools.get(TOOL_NAME);
		const cmd = captured.commands.get("todos");
		if (!tool || !cmd) throw new Error("not registered");
		const ctx = createMockCtx({ hasUI: true });
		const run = (params: Record<string, unknown>) =>
			tool.execute?.("tc", params as never, undefined as never, undefined as never, ctx as never);
		return { pi, captured, cmd, ctx, run, onChange };
	}

	// The triage message goes through the turn scheduler, which sends after a timer.
	beforeEach(() => {
		__resetState();
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
		__resetState();
	});

	it("says so when nothing waits", async () => {
		const { cmd, ctx } = setup();
		await cmd.handler("triage", ctx as never);
		expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("No todo is waiting"), "info");
	});

	it("records chosen and typed answers, skips, persists them and resumes the agent once", async () => {
		const { pi, captured, cmd, ctx, run, onChange } = setup();
		await run({ action: "create", subject: "Pick DB", decision: "Which?", decisionOptions: ["Postgres", "SQLite"] });
		await run({ action: "create", subject: "Name it", decision: "Name?" });
		await run({ action: "create", subject: "Later", decision: "Soon?" });
		const select = ctx.ui.select as ReturnType<typeof vi.fn>;
		select
			.mockResolvedValueOnce("Postgres")
			.mockResolvedValueOnce(TRIAGE_TYPE_ANSWER)
			.mockResolvedValueOnce(TRIAGE_SKIP);
		(ctx.ui.input as ReturnType<typeof vi.fn>).mockResolvedValueOnce("  monocoque ");
		const entriesBefore = captured.entries.length;

		await cmd.handler(" Triage ", ctx as never);

		expect(select.mock.calls[0][0]).toContain("Decision 1/3 · #1 Pick DB");
		expect(select.mock.calls[0][1]).toEqual(["Postgres", "SQLite", TRIAGE_TYPE_ANSWER, TRIAGE_SKIP]);
		const todos = getTodos("test-session");
		expect(todos.map((t) => t.decision?.answer)).toEqual(["Postgres", "monocoque", undefined]);
		expect(captured.entries.length - entriesBefore).toBe(2);
		expect(captured.entries.at(-1)?.customType).toBe(STATE_ENTRY_TYPE);
		expect(onChange).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		const [message, options] = (pi.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0];
		expect(message).toMatchObject({ customType: TRIAGE_MESSAGE_TYPE, display: true });
		expect(message.content).toContain("#1 Pick DB — Which? → Postgres");
		expect(message.content).toContain("#2 Name it — Name? → monocoque");
		expect(options).toEqual({ triggerTurn: true, deliverAs: "followUp" });
	});

	it("stops on Esc and sends nothing when no answer was given", async () => {
		const { pi, cmd, ctx, run, onChange } = setup();
		await run({ action: "create", subject: "a", decision: "q1" });
		await run({ action: "create", subject: "b", decision: "q2" });
		(ctx.ui.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
		await cmd.handler("triage", ctx as never);
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(ctx.ui.select).toHaveBeenCalledTimes(1);
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(onChange).not.toHaveBeenCalled();
	});

	it("skips a task the agent answered while the dialog was open", async () => {
		const { pi, cmd, ctx, run } = setup();
		await run({ action: "create", subject: "a", decision: "q1" });
		(ctx.ui.select as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			await run({ action: "update", id: 1, answer: "from chat" });
			return TRIAGE_TYPE_ANSWER;
		});
		(ctx.ui.input as ReturnType<typeof vi.fn>).mockResolvedValueOnce("late");
		await cmd.handler("triage", ctx as never);
		expect(getTodos("test-session")[0].decision?.answer).toBe("from chat");
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("not recorded"), "warning");
	});

	it("does not attach an answer to a question the agent asked while the dialog was open", async () => {
		const { pi, cmd, ctx, run } = setup();
		await run({
			action: "create",
			subject: "db",
			decision: "Postgres or SQLite?",
			decisionOptions: ["Postgres", "SQLite"],
		});
		(ctx.ui.select as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
			await run({
				action: "update",
				id: 1,
				decision: "Delete the production database?",
				decisionOptions: ["yes", "no"],
			});
			return "Postgres";
		});
		await cmd.handler("triage", ctx as never);
		const decision = getTodos("test-session")[0].decision;
		expect(decision?.question).toBe("Delete the production database?");
		expect(decision?.answer).toBeUndefined();
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("#1 changed"), "warning");
	});

	it("asks the turn scheduler for the answers turn, with the todo source", async () => {
		const { pi, cmd, ctx, run } = setup();
		await run({ action: "create", subject: "Pick DB", decision: "Which?", decisionOptions: ["Postgres"] });
		(ctx.ui.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce("Postgres");
		await cmd.handler("triage", ctx as never);

		const pending = turnScheduler(pi, ctx).pending();
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			source: "todo",
			deliverAs: "followUp",
			message: { customType: TRIAGE_MESSAGE_TYPE, display: true },
		});
		expect(pi.sendMessage).not.toHaveBeenCalled();
		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		expect(turnScheduler(pi, ctx).pending()).toHaveLength(0);
	});

	it("delivers the answers of two triages while the agent runs, one after each settled run", async () => {
		const { pi, captured, cmd, ctx, run } = setup();
		const idle = ctx.isIdle as ReturnType<typeof vi.fn>;
		idle.mockReturnValue(false);
		const select = ctx.ui.select as ReturnType<typeof vi.fn>;
		await run({ action: "create", subject: "a", decision: "q1", decisionOptions: ["x"] });
		select.mockResolvedValueOnce("x");
		await cmd.handler("triage", ctx as never);
		await run({ action: "create", subject: "b", decision: "q2", decisionOptions: ["y"] });
		select.mockResolvedValueOnce("y");
		await cmd.handler("triage", ctx as never);
		vi.advanceTimersByTime(SETTLE_DELAY_MS * 20);
		expect(pi.sendMessage).not.toHaveBeenCalled();

		const settled = async (): Promise<void> => {
			idle.mockReturnValue(true);
			for (const h of captured.events.get("agent_settled") ?? []) await h({ type: "agent_settled" }, ctx);
			vi.advanceTimersByTime(SETTLE_DELAY_MS);
		};
		await settled();
		await settled();
		const sent = (pi.sendMessage as ReturnType<typeof vi.fn>).mock.calls;
		expect(sent).toHaveLength(2);
		expect(sent[0][0].content).toContain("#1 a — q1 → x");
		expect(sent[1][0].content).toContain("#2 b — q2 → y");
		expect(sent.map((c) => c[1])).toEqual([
			{ triggerTurn: true, deliverAs: "followUp" },
			{ triggerTurn: true, deliverAs: "followUp" },
		]);
	});

	it("shows decisions first in /todos with the triage hint, and offers the argument", async () => {
		const { cmd, ctx, run } = setup();
		await run({ action: "create", subject: "plain" });
		await run({ action: "create", subject: "Pick DB", decision: "Which?", decisionOptions: ["a", "b"] });
		await cmd.handler("", ctx as never);
		const text = (ctx.ui.notify as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
		const lines = text.split("\n");
		expect(lines[0]).toBe("! 1 to decide · 1 pending");
		expect(lines[1]).toContain("Needs your decision");
		expect(lines[2]).toBe("  ! #2 Pick DB");
		expect(lines[3]).toBe("      ? Which?");
		expect(lines[4]).toBe("      options: a | b");
		expect(text).toContain("  ○ #1 plain");
		expect(text).not.toContain("○ #2");
		expect(lines.at(-1)).toBe("Run /todos triage to answer.");
		expect(cmd.getArgumentCompletions?.("tr")).toEqual([expect.objectContaining({ value: "triage" })]);
		expect(cmd.getArgumentCompletions?.("x")).toBeNull();
	});

	it("sanitizes model-written options before they reach the dialog", async () => {
		const { cmd, ctx, run } = setup();
		await run({
			action: "create",
			subject: "a",
			decision: "q",
			decisionOptions: ["\u001b[31mred\u001b[0m", "plain"],
		});
		await cmd.handler("triage", ctx as never);
		expect((ctx.ui.select as ReturnType<typeof vi.fn>).mock.calls[0][1]).toEqual([
			"red",
			"plain",
			TRIAGE_TYPE_ANSWER,
			TRIAGE_SKIP,
		]);
	});

	it("formats the resume message", () => {
		expect(triageMessage([{ id: 3, subject: "s", question: "q", answer: "a" }])).toBe(
			"The user answered open todo decisions:\n- #3 s — q → a\nContinue the affected tasks with these answers.",
		);
		expect(triageMessage([{ id: 1, subject: "\u001b]0;x\u0007s", question: "q", answer: "a" }])).toContain(
			"#1 s — q",
		);
	});
});

describe("overlay — decisions", () => {
	const identityTheme = {
		fg: (_c: string, text: string) => text,
		bg: (_c: string, text: string) => text,
		bold: (text: string) => text,
		strikethrough: (text: string) => text,
	};

	beforeEach(() => __resetState());
	afterEach(() => __resetState());

	it("shows the ! glyph, the question, and a heading badge with the triage command", async () => {
		setActiveRenderSession("test-session");
		const { pi, captured } = createMockPi();
		registerTodoTool(pi);
		const tool = captured.tools.get(TOOL_NAME);
		const ctx = createMockCtx();
		for (const params of [
			{ action: "create", subject: "plain" },
			{ action: "create", subject: "Pick DB", decision: "Which?" },
		]) {
			await tool?.execute?.("tc", params as never, undefined as never, undefined as never, ctx as never);
		}
		const ui = createMockUI() as unknown as ExtensionUIContext;
		const overlay = new TodoOverlay();
		overlay.setUICtx(ui);
		overlay.update();
		const factory = (ui.setWidget as ReturnType<typeof vi.fn>).mock.calls[0][1] as (
			tui: { requestRender: () => void },
			theme: typeof identityTheme,
		) => { render: (w: number) => string[] };
		const lines = factory({ requestRender: vi.fn() }, identityTheme).render(200);
		expect(lines[0]).toContain("Todos (0/2)  ! 1 to decide · /todos triage");
		expect(lines[1]).toContain("○ plain");
		expect(lines[2]).toContain("! Pick DB — Which?");
	});

	it("shows the answer of a decided task that is not completed yet", async () => {
		setActiveRenderSession("test-session");
		const { pi, captured } = createMockPi();
		registerTodoTool(pi);
		const tool = captured.tools.get(TOOL_NAME);
		const ctx = createMockCtx();
		for (const params of [
			{ action: "create", subject: "Pick DB", decision: "Which?" },
			{ action: "update", id: 1, answer: "Postgres" },
		]) {
			await tool?.execute?.("tc", params as never, undefined as never, undefined as never, ctx as never);
		}
		const ui = createMockUI() as unknown as ExtensionUIContext;
		const overlay = new TodoOverlay();
		overlay.setUICtx(ui);
		overlay.update();
		const factory = (ui.setWidget as ReturnType<typeof vi.fn>).mock.calls[0][1] as (
			tui: { requestRender: () => void },
			theme: typeof identityTheme,
		) => { render: (w: number) => string[] };
		const lines = factory({ requestRender: vi.fn() }, identityTheme).render(200);
		expect(lines[0]).not.toContain("to decide");
		expect(lines[1]).toContain("○ Pick DB → Postgres");
	});
});

describe("index hooks — session reminder and decision notice", () => {
	function setup() {
		const { pi, captured } = createMockPi();
		registerTodo(pi);
		const get = (name: string) => {
			const handler = captured.events.get(name)?.[0];
			if (!handler) throw new Error(`${name} not registered`);
			return handler as (event: unknown, ctx: unknown) => Promise<unknown>;
		};
		const tool = captured.tools.get(TOOL_NAME);
		// The branch mirrors what Pi stores: every state entry the tool appends.
		const branch: SessionEntry[] = [];
		const ctx = createMockCtx({ hasUI: true, branch });
		const run = async (params: Record<string, unknown>) => {
			await tool?.execute?.("tc", params as never, undefined as never, undefined as never, ctx as never);
			const last = captured.entries.at(-1);
			if (last)
				branch.push({ type: "custom", customType: last.customType, data: last.data } as unknown as SessionEntry);
		};
		return {
			ctx,
			run,
			sessionStart: get("session_start"),
			sessionCompact: get("session_compact"),
			beforeAgentStart: get("before_agent_start"),
			agentEnd: get("agent_end"),
		};
	}

	beforeEach(() => {
		__resetState();
		rmSync(CONFIG_PATH, { force: true });
	});
	afterEach(() => {
		__resetState();
		rmSync(CONFIG_PATH, { force: true });
	});

	it("adds a hidden reminder once per change, and again after compaction", async () => {
		const h = setup();
		await h.sessionStart({}, h.ctx);
		expect(await h.beforeAgentStart({}, h.ctx)).toBeUndefined();
		await h.run({ action: "create", subject: "Write tests" });
		const first = (await h.beforeAgentStart({}, h.ctx)) as { message: Record<string, unknown> };
		expect(first.message).toMatchObject({ customType: REMINDER_MESSAGE_TYPE, display: false });
		expect(first.message.content).toContain("[pending] #1 Write tests");
		expect(await h.beforeAgentStart({}, h.ctx)).toBeUndefined();
		await h.sessionCompact({}, h.ctx);
		expect(await h.beforeAgentStart({}, h.ctx)).toMatchObject({ message: { customType: REMINDER_MESSAGE_TYPE } });
		await h.run({ action: "update", id: 1, status: "in_progress" });
		expect(await h.beforeAgentStart({}, h.ctx)).toMatchObject({
			message: { content: expect.stringContaining("[in_progress] #1") },
		});
	});

	it("notifies open decisions when a session resumes with them", async () => {
		const h = setup();
		await h.sessionStart({}, h.ctx);
		await h.run({ action: "create", subject: "Pick DB", decision: "Which?" });
		const notify = h.ctx.ui.notify as ReturnType<typeof vi.fn>;
		notify.mockClear();
		await h.sessionStart({}, h.ctx);
		expect(notify).toHaveBeenCalledWith("! 1 todo needs your decision — run /todos triage", "warning");
		notify.mockClear();
		await h.agentEnd({}, h.ctx);
		expect(notify).not.toHaveBeenCalled();
	});

	it("adds no reminder when sessionReminder is false", async () => {
		mkdirSync(dirname(CONFIG_PATH), { recursive: true });
		writeFileSync(CONFIG_PATH, JSON.stringify({ sessionReminder: false }));
		const h = setup();
		await h.sessionStart({}, h.ctx);
		await h.run({ action: "create", subject: "x" });
		expect(await h.beforeAgentStart({}, h.ctx)).toBeUndefined();
	});

	it("tells the user about open decisions at the end of a run, once per set", async () => {
		const h = setup();
		await h.sessionStart({}, h.ctx);
		const notify = h.ctx.ui.notify as ReturnType<typeof vi.fn>;
		await h.run({ action: "create", subject: "Pick DB", decision: "Which?" });
		await h.agentEnd({}, h.ctx);
		expect(notify).toHaveBeenLastCalledWith("! 1 todo needs your decision — run /todos triage", "warning");
		notify.mockClear();
		await h.agentEnd({}, h.ctx);
		expect(notify).not.toHaveBeenCalled();
		await h.run({ action: "create", subject: "Name it", decision: "Name?" });
		await h.agentEnd({}, h.ctx);
		expect(notify).toHaveBeenLastCalledWith("! 2 todos need your decision — run /todos triage", "warning");
		notify.mockClear();
		await h.run({ action: "update", id: 1, answer: "a" });
		await h.run({ action: "update", id: 2, answer: "b" });
		await h.agentEnd({}, h.ctx);
		expect(notify).not.toHaveBeenCalled();
	});
});
