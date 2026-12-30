import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SETTLE_DELAY_MS, STATE_NOTE_MESSAGE_TYPE, turnScheduler } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import goalExtension from "./index.js";
import { formatGoalReminder, REMINDER_CRITERIA_LIMIT } from "./reminder.js";

const realSetTimeout = globalThis.setTimeout;
/** Let the turn scheduler send a waiting turn, as it does soon after a settled run. */
async function flushTurns(pi: unknown, ctx: unknown): Promise<void> {
	const scheduler = turnScheduler(pi as never, ctx as never);
	if (scheduler.pending().length === 0) return;
	if (globalThis.setTimeout !== realSetTimeout) await vi.advanceTimersByTimeAsync(SETTLE_DELAY_MS);
	else await new Promise((resolve) => realSetTimeout(resolve, SETTLE_DELAY_MS + 20));
}
const model = { provider: "test", id: "m" } as never;
const judgeModel = { provider: "judge", id: "j" } as never;
const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");
const DESK_COMMAND = { name: "desk", source: "extension", sourceInfo: {} } as never;
const REMINDER_TYPE = STATE_NOTE_MESSAGE_TYPE;
const CONTINUE_TYPE = "mono-goal-continue";

let entryCount = 0;
function assistantEntry(text: string) {
	entryCount += 1;
	return {
		type: "message",
		id: `r${entryCount}`,
		timestamp: new Date().toISOString(),
		message: { role: "assistant", content: text === "" ? [] : [{ type: "text", text }], timestamp: Date.now() },
	};
}

/** An assistant entry as Pi keeps a context overflow error: no text. */
function overflowEntry() {
	entryCount += 1;
	return {
		type: "message",
		id: `r${entryCount}`,
		timestamp: new Date().toISOString(),
		message: {
			role: "assistant",
			content: [],
			stopReason: "error",
			errorMessage: "prompt is too long",
			timestamp: Date.now(),
		},
	};
}

function verdicts(...items: Array<[string, string, string]>): string {
	return JSON.stringify({ verdicts: items.map(([id, verdict, reason]) => ({ id, verdict, reason })) });
}

type Result =
	| { message?: { customType: string; content: string; display: boolean; details?: { superseded?: boolean } } }
	| undefined;

function setup() {
	const { pi, captured } = createMockPi({ getCommands: vi.fn(() => [DESK_COMMAND]) });
	goalExtension(pi);
	const completeSimple = vi.fn(async () => ({
		role: "assistant",
		content: [{ type: "text", text: verdicts(["c1", "fail", "missing tests"], ["c2", "pass", "docs ok"]) }],
		stopReason: "stop",
	}));
	const branch: unknown[] = [assistantEntry("before the goal")];
	const ctx = createMockCtx({
		hasUI: true,
		mode: "tui",
		model,
		models: [model, judgeModel],
		sessionId: "sess1",
		branch: branch as never,
	}) as never as { ui: { notify: ReturnType<typeof vi.fn> }; modelRegistry: object };
	Object.defineProperty(ctx.modelRegistry, "runtime", { value: { completeSimple }, configurable: true });
	const fire = async (name: string, payload: Record<string, unknown> = {}): Promise<Result[]> => {
		const out: Result[] = [];
		for (const handler of captured.events.get(name) ?? []) {
			out.push((await handler({ type: name, ...payload }, ctx as never)) as Result);
		}
		return out;
	};
	const reminders = (results: Result[]) =>
		results.flatMap((result) => (result?.message?.customType === REMINDER_TYPE ? [result.message] : []));
	const userRun = async () => reminders(await fire("before_agent_start", { messageType: "user", prompt: "go" }));
	const settle = async (entries: unknown[] = [assistantEntry("Done: tests pass")]) => {
		await userRun();
		branch.push(...entries);
		await fire("agent_settled", { aborted: false });
		await flushTurns(pi, ctx);
	};
	const runCommand = async (args: string) => {
		const command = captured.commands.get("goal");
		if (!command) throw new Error("goal command is not registered");
		await command.handler(args, ctx as never);
	};
	const notices = () => ctx.ui.notify.mock.calls.map((call: unknown[]) => call[0] as string);
	const sent = () => (pi.sendMessage as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]);
	const flush = () => flushTurns(pi, ctx);
	return { fire, reminders, userRun, settle, runCommand, notices, sent, branch, flush };
}

beforeEach(() => {
	rmSync(CONFIG_PATH, { force: true });
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify({ judgeModel: "judge/j" }), "utf-8");
});

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
});

describe("goal reminder after a compaction", () => {
	it("is not sent before a compaction, nor after one with no goal", async () => {
		const { fire, userRun, runCommand } = setup();
		await fire("session_start", { reason: "startup" });
		expect(await userRun()).toEqual([]);
		await fire("session_compact", { reason: "threshold", willRetry: false });
		expect(await userRun()).toEqual([]);
		await fire("session_tree", {});
		expect(await userRun()).toEqual([]);
		// With a goal, the next compaction makes it due.
		await runCommand("Ship it | tests pass");
		await fire("session_compact", { reason: "threshold", willRetry: false });
		expect(await userRun()).toHaveLength(1);
	});

	it("sends the title, the criteria and the last verdicts once after a compaction", async () => {
		const { fire, userRun, settle, runCommand } = setup();
		await fire("session_start", { reason: "startup" });
		await runCommand("Ship it | tests pass | docs written");
		await settle();
		await fire("session_compact", { reason: "threshold", willRetry: false });
		const [reminder, ...rest] = await userRun();
		expect(rest).toEqual([]);
		expect(reminder.display).toBe(false);
		expect(reminder.content).toContain("Ship it");
		expect(reminder.content).toContain("c1 (fail): tests pass");
		expect(reminder.content).toContain("c2 (pass): docs written");
		expect(reminder.content).toMatch(/user text/i);
		expect(await userRun()).toEqual([]);
	});

	it("is sent after a tree jump, also with a goal not checked yet", async () => {
		const { fire, userRun, runCommand } = setup();
		await fire("session_start", { reason: "startup" });
		await runCommand("Ship it | tests pass");
		await fire("session_tree", {});
		const [reminder] = await userRun();
		expect(reminder.content).toContain("c1 (not checked yet): tests pass");
	});

	it("is sent with the run of a current continuation", async () => {
		const { fire, settle, runCommand, sent, reminders } = setup();
		await fire("session_start", { reason: "startup" });
		await runCommand("Ship it | tests pass | docs written");
		await settle();
		const continuation = sent().find((message) => message.customType === CONTINUE_TYPE);
		expect(continuation).toBeDefined();
		await fire("session_compact", { reason: "threshold", willRetry: false });
		const results = await fire("before_agent_start", { messageType: "custom", message: continuation });
		expect(reminders(results)).toHaveLength(1);
	});

	it("names the open goal decision of a stopped goal and says the goal waits", async () => {
		const { fire, userRun, settle, runCommand, notices } = setup();
		await fire("session_start", { reason: "startup" });
		await runCommand("--max 1 Ship it | tests pass | docs written");
		await settle();
		await settle();
		const id = notices()
			.at(-1)
			?.match(/desk decision #(\d+)/)?.[1];
		expect(id).toBeDefined();
		await fire("session_compact", { reason: "threshold", willRetry: false });
		const [reminder] = await userRun();
		expect(reminder.content).toContain(`#${id}`);
		expect(reminder.content).toMatch(/waits for the user/);
	});

	it("is not due after a session start", async () => {
		const { fire, userRun, runCommand } = setup();
		await fire("session_start", { reason: "startup" });
		await runCommand("Ship it | tests pass");
		await fire("session_compact", { reason: "threshold", willRetry: false });
		await fire("session_start", { reason: "reload" });
		expect(await userRun()).toEqual([]);
		await fire("session_compact", { reason: "threshold", willRetry: false });
		expect(await userRun()).toHaveLength(1);
	});
});

describe("goal reminder text and timing", () => {
	it("shows at most 10 criteria, not-passed first, then +N more", () => {
		const criteria = Array.from({ length: 12 }, (_, i) => ({
			id: `c${i + 1}`,
			text: `criterion ${i + 1}`,
			kind: "judgment" as const,
		}));
		const lastVerdicts = new Map(
			criteria.map((criterion, i) => [
				criterion.id,
				{ id: criterion.id, verdict: i < 10 ? "pass" : "fail", reason: "r" } as never,
			]),
		);
		const lines = formatGoalReminder({ title: "Ship it", criteria, lastVerdicts }).split("\n");
		const rows = lines.filter((line) => line.startsWith("- "));
		expect(REMINDER_CRITERIA_LIMIT).toBe(10);
		expect(rows).toHaveLength(10);
		expect(rows.slice(0, 2)).toEqual(["- c11 (fail): criterion 11", "- c12 (fail): criterion 12"]);
		expect(rows.at(-1)).toBe("- c8 (pass): criterion 8");
		expect(lines).toContain("+2 more");
	});

	it("gives a superseded continuation its own message and keeps the reminder due for the next run", async () => {
		const { fire, reminders, userRun, settle, runCommand, sent } = setup();
		await fire("session_start", { reason: "startup" });
		await runCommand("Ship it | tests pass");
		await settle();
		const late = sent().find((message) => message.customType === CONTINUE_TYPE);
		expect(late).toBeDefined();
		await fire("session_compact", { reason: "threshold", willRetry: false });
		// The user typed before the continuation ran: it no longer applies.
		await fire("input", { text: "wait", source: "interactive" });
		const results = await fire("before_agent_start", { messageType: "custom", message: late });
		expect(reminders(results)).toEqual([]);
		expect(results.some((result) => result?.message?.details?.superseded === true)).toBe(true);
		expect(await userRun()).toHaveLength(1);
	});
});

describe("a run whose compaction failed", () => {
	it("counts toward the limits and stops the goal, not a silent skip", async () => {
		const { fire, userRun, runCommand, notices, branch, flush } = setup();
		await fire("session_start", { reason: "startup" });
		await runCommand("Ship it | tests pass");
		const failedRun = async () => {
			await userRun();
			branch.push(overflowEntry());
			await fire("session_compact_failed", {
				reason: "overflow",
				errorMessage: "Context overflow recovery failed",
				aborted: false,
				willRetry: false,
				fromExtension: false,
			});
			await fire("agent_settled", { aborted: false });
			await flush();
		};
		await failedRun();
		expect(notices().at(-1)).toMatch(/^Goal not met \(1\/3\): c1 \(unknown\): .*compaction failed/);
		await failedRun();
		await failedRun();
		expect(notices().at(-1)).toMatch(/^Goal blocked, it needs the user: /);
	});

	it("stays a silent skip after an aborted compaction", async () => {
		const { fire, userRun, runCommand, notices, branch } = setup();
		await fire("session_start", { reason: "startup" });
		await runCommand("Ship it | tests pass");
		const before = notices().length;
		await userRun();
		branch.push(overflowEntry());
		await fire("session_compact_failed", {
			reason: "overflow",
			aborted: true,
			willRetry: false,
			fromExtension: false,
		});
		await fire("agent_settled", { aborted: false });
		expect(notices().length).toBe(before);
		// A failed threshold compaction is not an overflow: still a silent skip.
		await userRun();
		branch.push(overflowEntry());
		await fire("session_compact_failed", {
			reason: "threshold",
			aborted: false,
			willRetry: false,
			fromExtension: false,
		});
		await fire("agent_settled", { aborted: false });
		expect(notices().length).toBe(before);
		// A failure before the run started is not this run's.
		await fire("session_compact_failed", {
			reason: "overflow",
			aborted: false,
			willRetry: false,
			fromExtension: false,
		});
		await userRun();
		branch.push(overflowEntry());
		await fire("agent_settled", { aborted: false });
		expect(notices().length).toBe(before);
		// The failed overflow compaction of this run counts.
		await userRun();
		branch.push(overflowEntry());
		await fire("session_compact_failed", {
			reason: "overflow",
			aborted: false,
			willRetry: false,
			fromExtension: false,
		});
		await fire("agent_settled", { aborted: false });
		expect(notices().at(-1)).toMatch(/^Goal not met \(1\/3\)/);
	});
});
