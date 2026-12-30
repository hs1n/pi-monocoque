import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { configPath } from "@hs1n/rpiv-config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	__resetTurnKit,
	BUSY_POLL_MS,
	INPUT_HOLD_MS,
	SEND_GRACE_MS,
	SETTLE_DELAY_MS,
	type TurnRequest,
	type TurnSource,
	turnScheduler,
} from "./index.js";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

interface Sent {
	via: number;
	customType: string;
	content: string;
	options: unknown;
}

/** A fake Pi runner: one session, many `pi` objects, one shared event object per emit, handlers awaited in turn. */
function createHost(sessionId = "s1") {
	const handlers: Array<{ type: string; fn: Handler }> = [];
	const sent: Sent[] = [];
	const notices: string[] = [];
	const host = {
		idle: true,
		pendingMessages: false,
		/** The next send begins to start a run, then fails before `agent_start` (a `_prepareRun` failure). */
		failStart: false,
		sendThrows: false,
		/** Pi 1.8.0: true while `agent_settled` handlers run; a triggerTurn send then waits to the end. */
		emittingSettled: false,
		deferred: [] as Array<() => void>,
		/** A deferred send that starts no run at the end of the emission. */
		dropDeferred: false,
		sent,
		notices,
		handlers,
		ctx: undefined as unknown as ExtensionContext,
		makePi(via = 0): ExtensionAPI {
			return {
				on(type: string, fn: Handler) {
					handlers.push({ type, fn });
					return () => {};
				},
				sendMessage(message: { customType: string; content: string }, options: unknown) {
					if (host.sendThrows) throw new Error("stale pi");
					sent.push({ via, customType: message.customType, content: message.content, options });
					const start = (): void => {
						host.idle = false;
						if (host.failStart) {
							host.failStart = false;
							queueMicrotask(() => {
								host.idle = true;
							});
							return;
						}
						void host.emit("agent_start", { type: "agent_start" });
					};
					if (host.emittingSettled) host.deferred.push(start);
					else start();
				},
			} as unknown as ExtensionAPI;
		},
		async emit(type: string, event: unknown): Promise<void> {
			for (const h of handlers.filter((x) => x.type === type)) await h.fn(event, host.ctx);
		},
		async settle(): Promise<void> {
			host.idle = true;
			host.emittingSettled = true;
			try {
				await host.emit("agent_settled", { type: "agent_settled", aborted: false });
			} finally {
				host.emittingSettled = false;
			}
			for (const action of host.deferred.splice(0)) if (!host.dropDeferred) action();
		},
		count(type: string): number {
			return handlers.filter((x) => x.type === type).length;
		},
	};
	host.ctx = {
		isIdle: () => host.idle,
		hasPendingMessages: () => host.pendingMessages,
		sessionManager: { getSessionId: () => sessionId },
		ui: { notify: (text: string) => notices.push(text) },
	} as unknown as ExtensionContext;
	return host;
}

function req(source: TurnSource, key = "k", extra: Partial<TurnRequest> = {}): TurnRequest {
	return {
		source,
		key,
		message: { customType: `${source}-msg`, content: `${source}:${key}`, display: false },
		...extra,
	};
}

async function tick(ms = SETTLE_DELAY_MS): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
}

function writeConfig(text: string): void {
	const path = configPath("mono-turn-kit");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	__resetTurnKit();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("rule 1: idle only", () => {
	it("sends after the settle delay when the session is idle", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		s.request(req("goal"));
		expect(host.sent).toHaveLength(0);
		await tick();
		expect(host.sent.map((x) => x.content)).toEqual(["goal:k"]);
		expect(host.sent[0].options).toEqual({ triggerTurn: true });
	});

	it("passes deliverAs followUp through", async () => {
		const host = createHost();
		turnScheduler(host.makePi(), host.ctx).request(req("todo", "k", { deliverAs: "followUp" }));
		await tick();
		expect(host.sent[0].options).toEqual({ triggerTurn: true, deliverAs: "followUp" });
	});

	it("waits while the agent runs and sends after the next settled run", async () => {
		const host = createHost();
		host.idle = false;
		turnScheduler(host.makePi(), host.ctx).request(req("goal"));
		await tick(BUSY_POLL_MS * 3);
		expect(host.sent).toHaveLength(0);
		await host.settle();
		await tick();
		expect(host.sent).toHaveLength(1);
	});

	it("waits while a message is pending", async () => {
		const host = createHost();
		host.pendingMessages = true;
		turnScheduler(host.makePi(), host.ctx).request(req("goal"));
		await tick(BUSY_POLL_MS * 2);
		expect(host.sent).toHaveLength(0);
		host.pendingMessages = false;
		await tick(BUSY_POLL_MS);
		expect(host.sent).toHaveLength(1);
	});

	it("does not send during a compaction, and sends after it ends", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		// Pi 1.8.0: isIdle() is false while a compaction runs.
		host.idle = false;
		s.request(req("loop"));
		await tick(SETTLE_DELAY_MS);
		expect(host.sent).toHaveLength(0);
		host.idle = true;
		await host.emit("session_compact", { type: "session_compact" });
		await tick();
		expect(host.sent).toHaveLength(1);
	});

	it("waits after an input event so the prompt starts its run first", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		s.request(req("loop"));
		await host.emit("input", { type: "input", text: "hi", source: "interactive" });
		await tick(SETTLE_DELAY_MS);
		expect(host.sent).toHaveLength(0);
		await tick(INPUT_HOLD_MS);
		expect(host.sent).toHaveLength(1);
	});
});

describe("rule 2: one automatic send for each settled run", () => {
	it("sends one, then the next only after that turn settles", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		s.request(req("goal"));
		s.request(req("loop"));
		await tick();
		expect(host.sent).toHaveLength(1);
		// Idle again but the sent turn did not settle: still no second send.
		host.idle = true;
		await tick(BUSY_POLL_MS * 3);
		expect(host.sent).toHaveLength(1);
		await host.settle();
		await tick();
		expect(host.sent.map((x) => x.customType)).toEqual(["goal-msg", "loop-msg"]);
	});

	it("frees the slot when a send began to start a run and failed before agent_start", async () => {
		const host = createHost();
		host.failStart = true;
		const s = turnScheduler(host.makePi(), host.ctx);
		s.request(req("goal"));
		s.request(req("loop"));
		await tick();
		expect(host.sent).toHaveLength(1);
		await tick(SEND_GRACE_MS);
		expect(host.sent).toHaveLength(2);
	});

	it("keeps a send that Pi deferred during a slow agent_settled handler in flight: one send", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		host.handlers.push({
			type: "agent_settled",
			fn: () => new Promise((resolve) => setTimeout(resolve, SEND_GRACE_MS * 2)),
		});
		host.idle = false;
		s.request(req("loop"));
		s.request(req("goal"));
		s.request(req("desk"));
		const settled = host.settle();
		await tick(SEND_GRACE_MS * 2);
		await settled;
		expect(host.sent.map((x) => x.content)).toEqual(["desk:k"]);
		await tick(SEND_GRACE_MS * 2);
		expect(host.sent.map((x) => x.content)).toEqual(["desk:k"]);
	});

	it("frees the slot when sendMessage throws", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		host.sendThrows = true;
		s.request(req("goal"));
		await tick();
		expect(host.sent).toHaveLength(0);
		host.sendThrows = false;
		s.request(req("loop"));
		await tick();
		expect(host.sent.map((x) => x.content)).toEqual(["loop:k"]);
	});
});

describe("rule 3: priority", () => {
	it("acceptance: goal, desk and loop wait; the desk goes first, then goal, then loop", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		host.idle = false;
		s.request(req("loop"));
		s.request(req("goal"));
		s.request(req("desk"));
		await host.settle();
		await tick();
		expect(host.sent.map((x) => x.content)).toEqual(["desk:k"]);
		await host.settle();
		await tick();
		expect(host.sent.map((x) => x.content)).toEqual(["desk:k", "goal:k"]);
		await host.settle();
		await tick();
		expect(host.sent.map((x) => x.content)).toEqual(["desk:k", "goal:k", "loop:k"]);
	});

	it("orders desk > bash-guard > goal > todo > loop, and first in within one source", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		for (const source of ["loop", "todo", "goal", "bash-guard", "desk"] as const) s.request(req(source));
		s.request(req("desk", "second"));
		expect(s.pending().map((r) => `${r.source}:${r.key}`)).toEqual([
			"desk:k",
			"desk:second",
			"bash-guard:k",
			"goal:k",
			"todo:k",
			"loop:k",
		]);
		const order: string[] = [];
		for (let i = 0; i < 6; i++) {
			await tick();
			order.push(host.sent[host.sent.length - 1].content);
			await host.settle();
		}
		expect(order).toEqual(["desk:k", "desk:second", "bash-guard:k", "goal:k", "todo:k", "loop:k"]);
	});
});

describe("rule 4: replace on the same key", () => {
	it("replaces the message of a waiting request with the same source and key", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		s.request(req("goal", "g"));
		s.request({ ...req("goal", "g"), message: { customType: "goal-msg", content: "new", display: false } });
		s.request(req("goal", "other"));
		expect(s.pending().map((r) => r.message.content)).toEqual(["new", "goal:other"]);
		await tick();
		expect(host.sent[0].content).toBe("new");
	});

	it("cancel drops one key or the whole source", () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		s.request(req("goal", "a"));
		s.request(req("goal", "b"));
		s.request(req("loop", "a"));
		s.cancel("goal", "a");
		expect(s.pending().map((r) => `${r.source}:${r.key}`)).toEqual(["goal:b", "loop:a"]);
		s.cancel("goal");
		expect(s.pending().map((r) => `${r.source}:${r.key}`)).toEqual(["loop:a"]);
	});
});

describe("rule 5: expiry", () => {
	it("drops a request past expiresAt with no send", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		host.idle = false;
		s.request(req("goal", "k", { expiresAt: Date.now() + 500 }));
		await tick(1_000);
		await host.settle();
		await tick();
		expect(host.sent).toHaveLength(0);
		expect(s.pending()).toEqual([]);
	});

	it("drops a request that is already stale", () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		s.request(req("goal", "k", { expiresAt: Date.now() }));
		expect(s.pending()).toEqual([]);
	});
});

describe("rule 6: session budget", () => {
	async function runAutoTurns(host: ReturnType<typeof createHost>, s: ReturnType<typeof turnScheduler>, n: number) {
		for (let i = 0; i < n; i++) {
			s.request(req("loop", `t${i}`));
			await tick();
			await host.settle();
		}
	}

	it("acceptance: the 51st automatic turn in a row is not sent, and one notice shows", async () => {
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		await runAutoTurns(host, s, 52);
		expect(host.sent).toHaveLength(50);
		expect(host.notices).toEqual(["Automatic turns paused after 50 in a row. Type a prompt to go on."]);
		expect(s.pending()).toHaveLength(2);
	});

	it("a user prompt resets the count; an extension input does not", async () => {
		writeConfig(JSON.stringify({ maxAutoTurns: 2 }));
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		await runAutoTurns(host, s, 3);
		expect(host.sent).toHaveLength(2);
		await host.emit("input", { type: "input", text: "x", source: "extension" });
		await tick(INPUT_HOLD_MS);
		expect(host.sent).toHaveLength(2);
		await host.emit("input", { type: "input", text: "go", source: "rpc" });
		await tick(INPUT_HOLD_MS);
		expect(host.sent).toHaveLength(3);
		await host.settle();
		await runAutoTurns(host, s, 2);
		expect(host.sent).toHaveLength(4);
		expect(host.notices).toHaveLength(2);
	});

	it("only goal and loop count; desk, todo and bash-guard sends follow a user decision and still go at the limit", async () => {
		writeConfig(JSON.stringify({ maxAutoTurns: 1 }));
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		for (const source of ["bash-guard", "desk", "todo"] as const) {
			s.request(req(source, "a"));
			await tick();
			await host.settle();
		}
		s.request(req("goal"));
		await tick();
		await host.settle();
		expect(host.sent.map((x) => x.content)).toEqual(["bash-guard:a", "desk:a", "todo:a", "goal:k"]);
		s.request(req("loop"));
		s.request(req("desk", "b"));
		s.request(req("todo", "b"));
		s.request(req("bash-guard", "b"));
		for (let i = 0; i < 4; i++) {
			await tick();
			await host.settle();
		}
		await tick();
		expect(host.sent.map((x) => x.content).slice(4)).toEqual(["desk:b", "bash-guard:b", "todo:b"]);
		expect(host.notices).toHaveLength(1);
		expect(s.pending().map((r) => r.source)).toEqual(["loop"]);
	});

	it("a file that does not parse gives the strict value with one warning", async () => {
		writeConfig("{ not json");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		await runAutoTurns(host, s, 3);
		expect(host.sent).toHaveLength(3);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toContain("maxAutoTurns 50");
	});

	it("a bad maxAutoTurns value in a file that parses gives the default", async () => {
		writeConfig(JSON.stringify({ maxAutoTurns: 0 }));
		const host = createHost();
		const s = turnScheduler(host.makePi(), host.ctx);
		await runAutoTurns(host, s, 3);
		expect(host.sent).toHaveLength(3);
	});
});

describe("rule 7: session end", () => {
	it("session_shutdown drops all requests and the slot; an old handle does nothing", async () => {
		const host = createHost();
		const pi = host.makePi();
		const s = turnScheduler(pi, host.ctx);
		s.request(req("goal"));
		await host.emit("session_shutdown", { type: "session_shutdown", reason: "reload" });
		await tick(SEND_GRACE_MS);
		expect(host.sent).toHaveLength(0);
		expect(s.pending()).toEqual([]);
		s.request(req("loop"));
		await tick();
		expect(host.sent).toHaveLength(0);
		const fresh = turnScheduler(pi, host.ctx);
		expect(fresh.pending()).toEqual([]);
		fresh.request(req("loop"));
		await tick();
		expect(host.sent).toHaveLength(1);
	});

	it("keeps sessions apart", async () => {
		const a = createHost("a");
		const b = createHost("b");
		turnScheduler(a.makePi(), a.ctx).request(req("goal"));
		const sb = turnScheduler(b.makePi(), b.ctx);
		sb.request(req("loop"));
		await b.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
		await tick();
		expect(a.sent).toHaveLength(1);
		expect(b.sent).toHaveLength(0);
	});
});

describe("rule 8: shared state", () => {
	it("keeps a versioned slot under Symbol.for('mono-turn-kit.v1')", () => {
		const host = createHost();
		turnScheduler(host.makePi(), host.ctx).request(req("goal"));
		const slot = (globalThis as Record<symbol, { version: number; sessions: Map<string, unknown> }>)[
			Symbol.for("mono-turn-kit.v1")
		];
		expect(slot.version).toBe(1);
		expect([...slot.sessions.keys()]).toEqual(["s1"]);
		__resetTurnKit();
		expect((globalThis as Record<symbol, unknown>)[Symbol.for("mono-turn-kit.v1")]).toBeUndefined();
	});

	it("registers the hooks once for each pi object", () => {
		const host = createHost();
		const pi = host.makePi();
		turnScheduler(pi, host.ctx);
		turnScheduler(pi, host.ctx);
		expect(host.count("agent_settled")).toBe(1);
		turnScheduler(host.makePi(1), host.ctx);
		expect(host.count("agent_settled")).toBe(2);
	});

	it("two extensions with two module copies share one queue and send one turn per settled run", async () => {
		const host = createHost();
		const desk = turnScheduler(host.makePi(0), host.ctx);
		vi.resetModules();
		const copy = await import("./scheduler.js");
		const goal = copy.turnScheduler(host.makePi(1), host.ctx);
		// A slow handler of another extension between the two hooks.
		host.handlers.splice(host.handlers.length - 6, 0, {
			type: "agent_settled",
			fn: () => new Promise((resolve) => setTimeout(resolve, SETTLE_DELAY_MS * 3)),
		});
		host.idle = false;
		goal.request(req("goal"));
		desk.request(req("desk"));
		goal.request(req("loop"));
		expect(desk.pending().map((r) => r.source)).toEqual(["desk", "goal", "loop"]);
		const first = host.settle();
		await tick(SETTLE_DELAY_MS * 3);
		await first;
		await tick();
		expect(host.sent.map((x) => `${x.via}:${x.content}`)).toEqual(["0:desk:k"]);
		const settled = host.settle();
		await tick(SETTLE_DELAY_MS * 3);
		await settled;
		await tick();
		expect(host.sent.map((x) => `${x.via}:${x.content}`)).toEqual(["0:desk:k", "1:goal:k"]);
	});

	it("a second hook for the same settled event does not free the slot of a send made during that event", async () => {
		const host = createHost();
		const desk = turnScheduler(host.makePi(0), host.ctx);
		const goal = turnScheduler(host.makePi(1), host.ctx);
		host.handlers.splice(6, 0, {
			type: "agent_settled",
			fn: () => new Promise((resolve) => setTimeout(resolve, SETTLE_DELAY_MS * 3)),
		});
		host.dropDeferred = true;
		host.idle = false;
		desk.request(req("desk"));
		goal.request(req("goal"));
		const settled = host.settle();
		await tick(SETTLE_DELAY_MS * 3);
		await settled;
		await tick(BUSY_POLL_MS * 3);
		expect(host.sent.map((x) => x.content)).toEqual(["desk:k"]);
	});
});
