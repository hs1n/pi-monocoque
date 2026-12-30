import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BUSY_POLL_MS, SETTLE_DELAY_MS, STATE_NOTE_MESSAGE_TYPE, turnScheduler } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import monoLoop, {
	LOOP_COMMAND,
	LOOP_MESSAGE_TYPE,
	LOOP_NEXT_TOOL,
	LOOP_REQUEST_KEY,
	PAUSED_NOTICE,
	SEND_POLL_MS,
	START_TIMEOUT_MS,
	STATUS_KEY,
} from "./index.js";

const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-loop", "config.json");
const MINUTE = 60_000;

function writeConfig(text: string): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, text, "utf-8");
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 0, 1, 14, 5, 0));
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(dirname(CONFIG_PATH), { recursive: true, force: true });
});

function setup(options: { hasUI?: boolean; confirm?: boolean } = {}) {
	const { pi, captured } = createMockPi();
	monoLoop(pi);
	const entries: unknown[] = [];
	const state = { idle: true, pending: false };
	const ctx = createMockCtx({
		hasUI: options.hasUI ?? true,
		mode: "tui",
		branch: entries as never,
		ui: { confirm: vi.fn(async () => options.confirm ?? true) },
	});
	(ctx as { isIdle: () => boolean }).isIdle = () => state.idle;
	(ctx as { hasPendingMessages: () => boolean }).hasPendingMessages = () => state.pending;
	const ui = ctx.ui as unknown as {
		notify: ReturnType<typeof vi.fn>;
		setStatus: ReturnType<typeof vi.fn>;
		confirm: ReturnType<typeof vi.fn>;
	};
	const sendMessage = pi.sendMessage as unknown as ReturnType<typeof vi.fn>;

	/** Wait for the turn scheduler's timer: a requested turn is sent after SETTLE_DELAY_MS. */
	const flush = () => vi.advanceTimersByTimeAsync(SETTLE_DELAY_MS);
	/** Emit one event object to all handlers, as Pi does. A run makes the agent busy until it settles. */
	const emit = async (name: string, event: Record<string, unknown>) => {
		let result: unknown;
		if (name === "agent_start") state.idle = false;
		if (name === "agent_settled") state.idle = true;
		const payload = { type: name, ...event };
		for (const handler of captured.events.get(name) ?? []) {
			const value = await handler(payload, ctx);
			if (value !== undefined) result = value;
		}
		return result;
	};
	/** Run `/loop`, then wait for the scheduler, so a requested turn is sent. */
	const command = async (args: string) => {
		await captured.commands.get(LOOP_COMMAND)!.handler(args, ctx as never);
		await flush();
	};
	const scheduler = () => turnScheduler(pi, ctx as never);
	const sent = () =>
		sendMessage.mock.calls.map((call) => call[0] as { content: string; details: Record<string, unknown> });
	const last = () => sent().at(-1)!;
	const notices = () => ui.notify.mock.calls.map((call) => String(call[0]));
	const status = () => ui.setStatus.mock.calls.filter((call) => call[0] === STATUS_KEY).at(-1)?.[1];
	const tool = captured.tools.get(LOOP_NEXT_TOOL)!;
	const callTool = (params: Record<string, unknown>) =>
		tool.execute("call-1", params as never, undefined, undefined, ctx as never) as Promise<{
			content: Array<{ text: string }>;
			details: Record<string, unknown>;
			isError?: boolean;
		}>;

	/** `before_agent_start` for a loop turn, with no `agent_start` after it. */
	const claimRun = async (message?: ReturnType<typeof last>) => {
		await flush();
		return emit("before_agent_start", {
			messageType: "custom",
			message: { role: "custom", customType: LOOP_MESSAGE_TYPE, ...(message ?? last()) },
		});
	};
	/** Start the run of the last sent loop turn. */
	const startRun = async (message?: ReturnType<typeof last>) => {
		const result = await claimRun(message);
		await emit("agent_start", {});
		return result;
	};
	/** Run the last sent loop turn to its settle. */
	const runTurn = async (
		options: { aborted?: boolean; error?: boolean; during?: () => Promise<unknown> | unknown } = {},
	) => {
		await startRun();
		await options.during?.();
		await emit("agent_end", { messages: [{ role: "assistant", stopReason: options.error ? "error" : "stop" }] });
		await emit("agent_settled", { aborted: options.aborted ?? false });
	};

	return {
		pi,
		captured,
		ctx,
		ui,
		state,
		entries,
		emit,
		flush,
		scheduler,
		command,
		sent,
		last,
		notices,
		status,
		callTool,
		claimRun,
		startRun,
		runTurn,
	};
}

describe("a fixed loop", () => {
	it("sends the prompt at once with one header line, then 5 minutes after the run settles", async () => {
		const t = setup();
		await t.command("5m check CI on main");
		expect(t.sent()).toHaveLength(1);
		expect(t.last().content).toBe("Loop turn 1 of at most 20. Started by /loop at 14:05.\n\ncheck CI on main");
		expect((t.pi.sendMessage as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toEqual({
			triggerTurn: true,
		});
		expect(t.last().details).toMatchObject({ turn: 1 });
		await t.claimRun();
		expect(t.status()).toBe("loop #1 · running");
		await t.emit("agent_start", {});
		await t.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
		await t.emit("agent_settled", { aborted: false });
		expect(t.status()).toBe("loop #1 · next 5m");
		await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
		expect(t.sent()).toHaveLength(1);
		// The timer asks the scheduler for the turn; the scheduler sends it SETTLE_DELAY_MS later.
		await vi.advanceTimersByTimeAsync(1);
		expect(t.sent()).toHaveLength(1);
		await t.flush();
		expect(t.sent()).toHaveLength(2);
		expect(t.last().content).toMatch(/^Loop turn 2 of at most 20\./);
	});

	it("starts the next timer at the settle of its own run, not at the send", async () => {
		const t = setup();
		await t.command("5m check CI");
		await t.startRun();
		await vi.advanceTimersByTimeAsync(10 * MINUTE);
		expect(t.sent()).toHaveLength(1);
		await t.emit("agent_settled", { aborted: false });
		await vi.advanceTimersByTimeAsync(5 * MINUTE);
		await t.flush();
		expect(t.sent()).toHaveLength(2);
	});

	it("waits for a busy agent, sends once at the next settle, and queues no second turn", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(3 * MINUTE);
		expect(t.sent()).toHaveLength(1);
		expect(t.status()).toBe("loop #1 · waiting");
		// The user's run settles: the scheduler sends the waiting turn now.
		await t.emit("agent_settled", { aborted: false });
		await t.flush();
		expect(t.sent()).toHaveLength(2);
		// Another settle before the loop run starts sends nothing more.
		await t.emit("agent_settled", { aborted: false });
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(t.sent()).toHaveLength(2);
	});

	it("waits while messages are pending", async () => {
		const t = setup();
		t.state.pending = true;
		await t.command("1m check CI");
		expect(t.sent()).toHaveLength(0);
		t.state.pending = false;
		await t.emit("agent_settled", { aborted: false });
		await t.flush();
		expect(t.sent()).toHaveLength(1);
	});

	it("does not send during compaction, and sends when it ends", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(t.sent()).toHaveLength(1);
		// Pi emits session_compact while it still compacts: the agent is not idle yet.
		await t.emit("session_compact", {});
		expect(t.sent()).toHaveLength(1);
		t.state.idle = true;
		await vi.advanceTimersByTimeAsync(BUSY_POLL_MS + SETTLE_DELAY_MS);
		expect(t.sent()).toHaveLength(2);
	});

	it("sends after a failed compaction when the agent is idle again", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.emit("session_compact_failed", { reason: "manual", aborted: false, errorMessage: "x" });
		expect(t.sent()).toHaveLength(1);
		t.state.idle = true;
		await vi.advanceTimersByTimeAsync(BUSY_POLL_MS + SETTLE_DELAY_MS);
		expect(t.sent()).toHaveLength(2);
	});

	it("does not send while another run is open, and counts no failure while the turn waits", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		await t.emit("before_agent_start", { messageType: "user", prompt: "hi" });
		await t.emit("agent_start", {});
		await vi.advanceTimersByTimeAsync(MINUTE + START_TIMEOUT_MS);
		expect(t.sent()).toHaveLength(1);
		await t.emit("agent_settled", { aborted: false });
		await t.flush();
		expect(t.sent()).toHaveLength(2);
		await t.command("");
		expect(t.notices().at(-1)).toContain("Turns: 2 of at most 20.");
	});

	it("ends at the deadline when it comes inside an interval, and sends nothing", async () => {
		writeConfig(JSON.stringify({ maxDurationHours: 0.05 }));
		const t = setup();
		await t.command("5m check CI");
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(3 * MINUTE);
		expect(t.notices().at(-1)).toContain("(maxDurationHours 0.05)");
		expect(t.sent()).toHaveLength(1);
	});

	it("does not count a run that the loop did not send", async () => {
		const t = setup();
		await t.command("5m check CI");
		await t.runTurn();
		// A user run that is aborted does not pause the loop.
		await t.emit("before_agent_start", { messageType: "user", prompt: "hi" });
		await t.emit("agent_settled", { aborted: true });
		expect(t.notices()).not.toContain(PAUSED_NOTICE);
		await vi.advanceTimersByTimeAsync(5 * MINUTE);
		await t.flush();
		expect(t.sent()).toHaveLength(2);
	});

	it("counts a sent turn whose run never starts as a failed run", async () => {
		writeConfig(JSON.stringify({ maxFailures: 1 }));
		const t = setup();
		await t.command("5m check CI");
		// The watchdog starts when the loop sees that the scheduler sent the turn.
		await vi.advanceTimersByTimeAsync(SEND_POLL_MS + START_TIMEOUT_MS);
		expect(t.notices().at(-1)).toContain("maxFailures 1");
	});

	it("counts a run that fails before agent_start as a failed run, and goes on", async () => {
		const t = setup();
		// Pi marks the run active in the same tick as the send; the run then fails before agent_start.
		(t.pi.sendMessage as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
			t.state.idle = false;
		});
		await t.command("1m check CI");
		await t.claimRun();
		t.state.idle = true;
		await vi.advanceTimersByTimeAsync(SEND_POLL_MS + START_TIMEOUT_MS);
		expect(t.status()).toBe("loop #1 · next 1m");
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.flush();
		expect(t.sent()).toHaveLength(2);
		t.state.idle = true;
		await t.runTurn({ error: true });
		expect(t.notices().at(-1)).toContain("(maxFailures 2)");
	});

	it("accepts a turn that starts after the watchdog, and takes its failure back", async () => {
		const t = setup();
		await t.command("5m check CI");
		const first = t.last();
		await vi.advanceTimersByTimeAsync(SEND_POLL_MS + START_TIMEOUT_MS);
		await t.startRun(first);
		await t.emit("agent_end", { messages: [{ role: "assistant", stopReason: "error" }] });
		await t.emit("agent_settled", { aborted: false });
		// One failure only: without the take-back this is the second, and maxFailures 2 stops the loop.
		expect(t.notices().join("\n")).not.toContain("maxFailures");
		expect(t.status()).toBe("loop #1 · next 5m");
		expect(t.sent()).toHaveLength(1);
	});
});

describe("/loop status, off and resume", () => {
	it("shows the loop, or that none runs", async () => {
		const t = setup();
		await t.command("");
		expect(t.notices().at(-1)).toMatch(/^No loop runs\./);
		await t.command("5m check CI");
		await t.runTurn();
		await t.command("");
		const view = t.notices().at(-1)!;
		expect(view).toContain("Loop (every 5m, started 14:05): check CI");
		expect(view).toContain("Turns: 1 of at most 20. Next: 14:10 (in 5m).");
		expect(view).toContain("Spend since /loop: $0 of $1.");
		expect(view).toContain("8 h, 2 failed runs in a row");
	});

	it("/loop off stops the loop and clears the status line", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		await t.command("off");
		expect(t.notices().at(-1)).toBe("Loop stopped. The current run continues.");
		expect(t.status()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(10 * MINUTE);
		expect(t.sent()).toHaveLength(1);
		await t.command("off");
		expect(t.notices().at(-1)).toBe("No loop runs.");
	});

	it("defuses a sent turn of a loop that is off", async () => {
		const t = setup();
		await t.command("1m check CI");
		const stale = t.last();
		await t.command("off");
		const result = (await t.startRun(stale)) as { message?: { content: string } };
		expect(result.message?.content).toMatch(/no longer applies/);
	});

	it("refuses /loop resume when no loop is paused", async () => {
		const t = setup();
		await t.command("resume");
		expect(t.notices().at(-1)).toMatch(/^No paused loop\./);
	});

	it("shows a parse error", async () => {
		const t = setup();
		await t.command("5min check CI");
		expect(t.notices().at(-1)).toContain('"5min" is not an interval');
		expect(t.sent()).toHaveLength(0);
	});
});

describe("one loop per session", () => {
	it("asks to replace the loop, and replaces it", async () => {
		const t = setup({ confirm: true });
		await t.command("5m first");
		await t.runTurn();
		await t.command("5m second");
		expect(t.ui.confirm).toHaveBeenCalledTimes(1);
		expect(t.last().content).toMatch(/second$/);
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(5 * MINUTE);
		expect(t.sent().filter((message) => message.content.endsWith("first"))).toHaveLength(1);
	});

	it("keeps the loop when the user declines", async () => {
		const t = setup({ confirm: false });
		await t.command("5m first");
		await t.command("5m second");
		expect(t.notices().at(-1)).toBe("The current loop stays.");
		expect(t.sent()).toHaveLength(1);
	});

	it("refuses with no UI", async () => {
		const t = setup({ hasUI: false });
		await t.command("5m first");
		await t.command("5m second");
		expect(t.notices().at(-1)).toMatch(/^A loop runs already\./);
		expect(t.sent()).toHaveLength(1);
	});
});

describe("the limits", () => {
	it("stops at maxTurns", async () => {
		writeConfig(JSON.stringify({ maxTurns: 2 }));
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.runTurn();
		expect(t.notices().at(-1)).toBe(
			"Loop stopped: it sent 2 turns (maxTurns 2). Run /loop again to start a new loop.",
		);
		await vi.advanceTimersByTimeAsync(10 * MINUTE);
		expect(t.sent()).toHaveLength(2);
	});

	it("stops at maxDurationHours on time, also inside an interval", async () => {
		writeConfig(JSON.stringify({ maxDurationHours: 0.1 }));
		const t = setup();
		await t.command("5m check CI");
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(5 * MINUTE);
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(t.notices().at(-1)).toContain("(maxDurationHours 0.1)");
		expect(t.sent()).toHaveLength(2);
	});

	it("stops at maxCostUsd, counting the session spend after /loop only", async () => {
		const t = setup();
		const usage = (total: number) => ({ cost: { total } });
		t.entries.push({ type: "usage", timestamp: new Date(Date.now() - 1000).toISOString(), usage: usage(50) });
		await t.command("5m check CI");
		await t.runTurn({
			during: () => {
				t.entries.push({ type: "usage", timestamp: new Date(Date.now() + 1000).toISOString(), usage: usage(0.6) });
			},
		});
		expect(t.notices().at(-1)).toMatch(/^Loop started/);
		await vi.advanceTimersByTimeAsync(5 * MINUTE);
		await t.runTurn({
			during: () => {
				t.entries.push({
					type: "message",
					timestamp: new Date(Date.now() + 1000).toISOString(),
					message: { role: "assistant", usage: usage(0.5) },
				});
			},
		});
		expect(t.notices().at(-1)).toBe(
			"Loop stopped: the session spent $1.1 since /loop (maxCostUsd 1). Run /loop again to start a new loop.",
		);
	});

	it("stops after maxFailures error runs in a row, and a good run resets the count", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn({ error: true });
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.runTurn({ error: true });
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.flush();
		expect(t.sent()).toHaveLength(4);
		await t.runTurn({ error: true });
		expect(t.notices().at(-1)).toContain("2 loop runs in a row failed (maxFailures 2)");
	});

	it("counts a loop run whose compaction failed after a good end as a failed run", async () => {
		const t = setup();
		await t.command("1m check CI");
		const failed = { reason: "threshold", aborted: false, willRetry: false, fromExtension: false };
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(MINUTE);
		// Pi compacts after agent_end and before agent_settled.
		await t.startRun();
		await t.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
		await t.emit("session_compact_failed", { ...failed, errorMessage: "summary failed" });
		await t.emit("agent_settled", { aborted: false });
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.flush();
		expect(t.sent()).toHaveLength(3);
		// A compaction that fails inside the run, before its last agent_end, counts too.
		await t.runTurn({ during: () => t.emit("session_compact_failed", { ...failed, errorMessage: "x" }) });
		expect(t.notices().at(-1)).toContain("2 loop runs in a row failed (maxFailures 2)");
	});

	it("does not count a failed compaction that a later compaction of the run repairs", async () => {
		const t = setup();
		await t.command("1m check CI");
		const failed = { reason: "threshold", aborted: false, willRetry: false, fromExtension: false };
		for (let i = 0; i < 3; i++) {
			await t.runTurn({
				during: async () => {
					await t.emit("session_compact_failed", { ...failed, errorMessage: "x" });
					await t.emit("session_compact", { reason: "threshold", willRetry: false, fromExtension: false });
				},
			});
			await vi.advanceTimersByTimeAsync(MINUTE);
		}
		await t.flush();
		expect(t.sent()).toHaveLength(4);
	});

	it("does not count an aborted compaction, or one outside a loop run", async () => {
		const t = setup();
		await t.command("1m check CI");
		const aborted = { reason: "manual", aborted: true, willRetry: false, fromExtension: false };
		for (let i = 0; i < 3; i++) {
			await t.runTurn({ during: () => t.emit("session_compact_failed", aborted) });
			await t.emit("session_compact_failed", { ...aborted, aborted: false, errorMessage: "x" });
			await vi.advanceTimersByTimeAsync(MINUTE);
		}
		await t.flush();
		expect(t.sent()).toHaveLength(4);
	});

	it("pauses on an aborted loop run and resumes at once, keeping the failure count", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn({ aborted: true });
		expect(t.notices().at(-1)).toBe(PAUSED_NOTICE);
		expect(t.status()).toBe("loop #1 · paused");
		await vi.advanceTimersByTimeAsync(10 * MINUTE);
		expect(t.sent()).toHaveLength(1);
		await t.command("resume");
		expect(t.sent()).toHaveLength(2);
		await t.runTurn({ aborted: true });
		expect(t.notices().at(-1)).toContain("(maxFailures 2)");
	});

	it("stops at session_shutdown", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		await t.emit("session_shutdown", {});
		await vi.advanceTimersByTimeAsync(10 * MINUTE);
		expect(t.sent()).toHaveLength(1);
	});

	it("uses the strict defaults for a config that does not parse, and warns once", async () => {
		writeConfig("{ not json");
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const t = setup();
		await t.command("5m first");
		await t.command("off");
		await t.command("5m second");
		const warnings = t.notices().filter((notice) => notice.startsWith("mono-loop config:"));
		expect(warnings).toHaveLength(1);
		expect(t.last().content).toMatch(/^Loop turn 1 of at most 20\./);
	});
});

describe("a self-paced loop", () => {
	it("activates loop_next only while it runs, and adds the rule", async () => {
		const t = setup();
		expect(t.pi.getActiveTools()).not.toContain(LOOP_NEXT_TOOL);
		await t.command("check CI");
		expect(t.pi.getActiveTools()).toContain(LOOP_NEXT_TOOL);
		expect(t.last().content).toContain("call loop_next once");
		await t.command("off");
		expect(t.pi.getActiveTools()).not.toContain(LOOP_NEXT_TOOL);
	});

	it("waits the delay that loop_next asks for, clamped", async () => {
		const t = setup();
		await t.command("check CI");
		await t.runTurn({ during: () => t.callTool({ delaySeconds: 10, reason: "soon" }) });
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.flush();
		expect(t.sent()).toHaveLength(2);
		let reply: Awaited<ReturnType<typeof t.callTool>> | undefined;
		await t.runTurn({
			during: async () => {
				reply = await t.callTool({ delaySeconds: 99_999, reason: "later" });
			},
		});
		expect(reply?.details).toEqual({ delaySeconds: 3600, stop: false, noop: false });
		await vi.advanceTimersByTimeAsync(60 * MINUTE - 1);
		expect(t.sent()).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		await t.flush();
		expect(t.sent()).toHaveLength(3);
	});

	it("waits 1200 s when the run did not call loop_next, and says so in the next prompt", async () => {
		const t = setup();
		await t.command("check CI");
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(20 * MINUTE - 1);
		expect(t.sent()).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		await t.flush();
		expect(t.last().content).toContain("did not call loop_next, so the loop waited 1200 s");
		await t.runTurn({ during: () => t.callTool({ delaySeconds: 60, reason: "r" }) });
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.flush();
		expect(t.last().content).not.toContain("did not call");
	});

	it("doubles the delay from the third noop turn in a row", async () => {
		const t = setup();
		await t.command("check CI");
		for (let i = 0; i < 2; i++) {
			await t.runTurn({ during: () => t.callTool({ delaySeconds: 300, reason: "same", noop: true }) });
			await vi.advanceTimersByTimeAsync(5 * MINUTE);
		}
		await t.flush();
		expect(t.sent()).toHaveLength(3);
		await t.runTurn({ during: () => t.callTool({ delaySeconds: 300, reason: "same", noop: true }) });
		await vi.advanceTimersByTimeAsync(5 * MINUTE);
		expect(t.sent()).toHaveLength(3);
		await vi.advanceTimersByTimeAsync(5 * MINUTE);
		await t.flush();
		expect(t.sent()).toHaveLength(4);
	});

	it("stops when loop_next says stop, and shows the reason", async () => {
		const t = setup();
		await t.command("check CI");
		await t.runTurn({ during: () => t.callTool({ delaySeconds: 60, reason: "CI is green", stop: true }) });
		expect(t.notices().at(-1)).toBe("Loop stopped by the model: CI is green");
		expect(t.pi.getActiveTools()).not.toContain(LOOP_NEXT_TOOL);
		await vi.advanceTimersByTimeAsync(60 * MINUTE);
		expect(t.sent()).toHaveLength(1);
	});

	it("refuses loop_next outside a self-paced loop run", async () => {
		const t = setup();
		const none = await t.callTool({ delaySeconds: 60, reason: "r" });
		expect(none.isError).toBe(true);
		expect(none.details.error).toBe("no self-paced loop turn runs now");
		await t.command("5m fixed");
		await t.startRun();
		const fixed = await t.callTool({ delaySeconds: 60, reason: "r" });
		expect(fixed.isError).toBe(true);
	});

	it("strips a leftover loop_next at session_start", async () => {
		const t = setup();
		t.pi.setActiveTools([...t.pi.getActiveTools(), LOOP_NEXT_TOOL]);
		await t.emit("session_start", { reason: "startup" });
		expect(t.pi.getActiveTools()).not.toContain(LOOP_NEXT_TOOL);
	});
});

describe("the reminder after a compaction", () => {
	const compacted = { reason: "threshold", willRetry: false, fromExtension: false };
	const userRun = (t: ReturnType<typeof setup>) =>
		t.emit("before_agent_start", { messageType: "user", prompt: "hi" }) as Promise<
			{ message: { customType: string; content: string; display: boolean } } | undefined
		>;

	it("is sent once, hidden, to the next run that is not a loop turn", async () => {
		const t = setup();
		await t.command("5m check CI on main");
		await t.runTurn();
		expect(await userRun(t)).toBeUndefined();
		await t.emit("session_compact", compacted);
		const result = await userRun(t);
		expect(result?.message).toMatchObject({ customType: STATE_NOTE_MESSAGE_TYPE, display: false });
		expect(result?.message.content).toContain(
			"A /loop runs in this session (every 5m). It sent turn 1 of at most 20.",
		);
		expect(result?.message.content).toContain("\n\ncheck CI on main\n\n");
		expect(result?.message.content).toContain("do not do the loop prompt and do not call loop_next");
		expect(await userRun(t)).toBeUndefined();
	});

	it("names a self-paced loop and a paused loop", async () => {
		const t = setup();
		await t.command("watch the deploy");
		await t.runTurn({ aborted: true });
		await t.emit("session_compact", compacted);
		const content = (await userRun(t))?.message.content ?? "";
		expect(content).toContain("(self-paced)");
		expect(content).toContain("The loop is paused.");
	});

	it("is not sent on a loop turn, which has the prompt itself", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		await t.emit("session_compact", compacted);
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(await t.claimRun()).toBeUndefined();
		await t.emit("agent_start", {});
		await t.emit("agent_settled", { aborted: false });
		expect(await userRun(t)).toBeUndefined();
	});

	it("stays due on a superseded loop message, and goes to the next run", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		await t.emit("session_compact", compacted);
		const stale = await t.claimRun({ ...t.last(), details: { ...t.last().details, turn: 99 } });
		expect(stale).toMatchObject({ message: { details: { superseded: true } } });
		const result = await userRun(t);
		expect(result?.message).toMatchObject({ customType: STATE_NOTE_MESSAGE_TYPE, display: false });
		expect(result?.message.content).toContain("A /loop runs in this session");
	});

	it("is not sent after a failed compaction, or after /loop off", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		await t.emit("session_compact_failed", { ...compacted, aborted: false, errorMessage: "x" });
		expect(await userRun(t)).toBeUndefined();
		await t.emit("agent_settled", { aborted: false });
		await t.emit("session_compact", compacted);
		await t.command("off");
		expect(await userRun(t)).toBeUndefined();
	});
});

describe("the turn scheduler", () => {
	it("gets each loop turn as a request with the loop source, and sends it when the agent is idle", async () => {
		const t = setup();
		await t.captured.commands.get(LOOP_COMMAND)!.handler("5m check CI", t.ctx as never);
		const pending = t.scheduler().pending();
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			source: "loop",
			key: LOOP_REQUEST_KEY,
			message: { customType: LOOP_MESSAGE_TYPE, display: true, details: { turn: 1 } },
		});
		expect(pending[0].deliverAs).toBeUndefined();
		expect(t.sent()).toHaveLength(0);
		expect(t.status()).toBe("loop #0 · waiting");
		await t.flush();
		expect(t.sent()).toHaveLength(1);
		expect((t.pi.sendMessage as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toEqual({
			triggerTurn: true,
		});
		expect(t.scheduler().pending()).toHaveLength(0);
	});

	it("sends a desk answer before a waiting loop turn, and the loop turn after the desk run settles", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(MINUTE);
		t.scheduler().request({
			source: "desk",
			key: "answer",
			message: { customType: "mono-desk-answer", content: "the answer", display: true },
			deliverAs: "followUp",
		});
		expect(
			t
				.scheduler()
				.pending()
				.map((r) => r.source),
		).toEqual(["desk", "loop"]);
		await t.emit("agent_settled", { aborted: false });
		await t.flush();
		expect(t.sent()).toHaveLength(2);
		expect(t.last()).toMatchObject({ customType: "mono-desk-answer" });
		// The desk run starts and settles: then the loop turn goes.
		await t.emit("before_agent_start", { messageType: "custom", message: { customType: "mono-desk-answer" } });
		await t.emit("agent_start", {});
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(t.sent()).toHaveLength(2);
		await t.emit("agent_settled", { aborted: false });
		await t.flush();
		expect(t.sent()).toHaveLength(3);
		expect(t.last().content).toMatch(/^Loop turn 2 of at most 20\./);
		await t.runTurn();
		expect(t.notices().join("\n")).not.toContain("Loop stopped");
	});

	it("counts no failed run while the turn waits at the session budget, also when idle", async () => {
		const turnKitConfig = join(process.env.HOME!, ".config", "mono-turn-kit", "config.json");
		mkdirSync(dirname(turnKitConfig), { recursive: true });
		writeFileSync(turnKitConfig, JSON.stringify({ maxAutoTurns: 1 }), "utf-8");
		writeConfig(JSON.stringify({ maxFailures: 1 }));
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		await vi.advanceTimersByTimeAsync(MINUTE + 3 * START_TIMEOUT_MS);
		expect(t.sent()).toHaveLength(1);
		expect(t.scheduler().pending()).toHaveLength(1);
		expect(t.notices().join("\n")).not.toContain("maxFailures");
		expect(t.status()).toBe("loop #1 · waiting");
		rmSync(dirname(turnKitConfig), { recursive: true, force: true });
	});

	it("cancels a waiting loop turn at /loop off and at a spend stop", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(t.scheduler().pending()).toHaveLength(1);
		await t.command("off");
		expect(t.scheduler().pending()).toHaveLength(0);
		t.state.idle = true;
		await vi.advanceTimersByTimeAsync(BUSY_POLL_MS * 2);
		expect(t.sent()).toHaveLength(1);

		// The spend passes the limit in another run while the loop turn waits.
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(t.scheduler().pending()).toHaveLength(1);
		t.entries.push({ type: "usage", timestamp: new Date(Date.now()).toISOString(), usage: { cost: { total: 2 } } });
		await t.emit("agent_settled", { aborted: false });
		expect(t.notices().at(-1)).toContain("(maxCostUsd 1)");
		expect(t.scheduler().pending()).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(BUSY_POLL_MS * 2);
		expect(t.sent()).toHaveLength(2);
	});

	it("starts the watchdog at the send, not at the request", async () => {
		writeConfig(JSON.stringify({ maxFailures: 1 }));
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		// The turn waits 119 s behind a busy agent, then goes; its run starts 5 s later.
		await vi.advanceTimersByTimeAsync(MINUTE + START_TIMEOUT_MS - 1_000);
		await t.emit("agent_settled", { aborted: false });
		await t.flush();
		expect(t.sent()).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(t.notices().join("\n")).not.toContain("maxFailures");
		await t.runTurn();
		expect(t.notices().join("\n")).not.toContain("Loop stopped");
	});

	it("stops on time when the deadline passes while the turn waits", async () => {
		writeConfig(JSON.stringify({ maxDurationHours: 0.05 }));
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(2 * MINUTE);
		expect(t.notices().join("\n")).not.toContain("maxDurationHours");
		expect(t.scheduler().pending()).toHaveLength(1);
		// The deadline is at 3 min: the request expires, and the loop stops within a few polls.
		await vi.advanceTimersByTimeAsync(MINUTE + 3 * SEND_POLL_MS);
		expect(t.notices().at(-1)).toContain("(maxDurationHours 0.05)");
		expect(t.scheduler().pending()).toHaveLength(0);
		t.state.idle = true;
		await vi.advanceTimersByTimeAsync(BUSY_POLL_MS * 2);
		expect(t.sent()).toHaveLength(1);
	});

	it("names the sent turns in the reminder and in /loop while a turn waits", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(t.scheduler().pending()).toHaveLength(1);
		await t.emit("session_compact", { reason: "threshold", willRetry: false, fromExtension: false });
		const result = (await t.emit("before_agent_start", { messageType: "user", prompt: "hi" })) as
			| { message: { content: string } }
			| undefined;
		expect(result?.message.content).toContain("It sent turn 1 of at most 20.");
		await t.command("");
		expect(t.notices().at(-1)).toContain("Turns: 1 of at most 20. Next: when the agent is idle.");
	});

	it("drops a waiting loop turn at session_shutdown", async () => {
		const t = setup();
		await t.command("1m check CI");
		await t.runTurn();
		t.state.idle = false;
		await vi.advanceTimersByTimeAsync(MINUTE);
		await t.emit("session_shutdown", {});
		t.state.idle = true;
		await vi.advanceTimersByTimeAsync(BUSY_POLL_MS * 2);
		expect(t.sent()).toHaveLength(1);
	});
});
