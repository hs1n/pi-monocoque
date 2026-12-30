import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import deskExtension from "../mono-desk/index.js";
import { __resetDesk } from "../mono-desk/watcher.js";
import goalExtension from "../mono-goal/index.js";
import loopExtension, { LOOP_MESSAGE_TYPE } from "../mono-loop/index.js";
import webExtension from "../rpiv-web-tools/index.js";
import { SETTLE_DELAY_MS, STATE_NOTE_LIMIT, STATE_NOTE_MESSAGE_TYPE } from "./index.js";

type Name = "goal" | "loop" | "desk" | "web";
type Note = { customType: string; content: string; display: boolean; details?: { sections?: string[] } };

const GOAL_CONFIG = join(process.env.HOME!, ".config", "mono-goal", "config.json");
const DESK_COMMAND = { name: "desk", source: "extension", sourceInfo: {} } as never;
const EXTENSIONS: Record<Name, (pi: ExtensionAPI) => void> = {
	goal: goalExtension,
	loop: loopExtension,
	desk: deskExtension,
	web: webExtension,
};

let dir: string;

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "turn-kit-note-"));
	await __resetDesk(join(dir, "desk.db"));
	vi.stubEnv("PI_DESK_ROLE", "");
	mkdirSync(dirname(GOAL_CONFIG), { recursive: true });
	writeFileSync(GOAL_CONFIG, JSON.stringify({ judgeModel: "judge/j" }), "utf-8");
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
});

afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	await __resetDesk();
	rmSync(GOAL_CONFIG, { force: true });
	rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const entry = (fields: Record<string, unknown>) => ({
	id: `e${++n}`,
	parentId: null,
	timestamp: "2026-12-30T00:00:00.000Z",
	...fields,
});

/** The four siblings in one session, as Pi loads them: one `pi` each, one ctx for each emission. */
function setup(order: Name[]) {
	const kept = entry({ type: "message", message: { role: "user", content: "hi", timestamp: 0 } });
	const branch: unknown[] = [
		entry({
			type: "message",
			message: {
				role: "toolResult",
				toolCallId: "c",
				toolName: "web_fetch",
				content: [],
				isError: false,
				timestamp: 0,
			},
		}),
		kept,
	];
	const model = { provider: "test", id: "m" } as never;
	const judge = { provider: "judge", id: "j" } as never;
	const base = createMockCtx({
		sessionId: "sess1",
		hasUI: true,
		mode: "tui",
		model,
		models: [model, judge],
		branch: branch as never,
	});
	(base.ui as { setTitle?: unknown }).setTitle = vi.fn();
	const pis = new Map<Name, ReturnType<typeof createMockPi>>();
	for (const name of order) {
		const mock = createMockPi({ getCommands: vi.fn(() => [DESK_COMMAND]) });
		EXTENSIONS[name](mock.pi);
		pis.set(name, mock);
	}
	const emit = async (type: string, event: Record<string, unknown> = {}) => {
		const ctx = Object.create(base) as ExtensionContext;
		const out: unknown[] = [];
		for (const name of order) {
			for (const h of pis.get(name)?.captured.events.get(type) ?? []) {
				const result = await h({ type, ...event }, ctx);
				if (result !== undefined) out.push(result);
			}
		}
		return out;
	};
	const notes = (results: unknown[]) =>
		(results as Array<{ message?: Note }>).flatMap((r) =>
			r.message?.customType === STATE_NOTE_MESSAGE_TYPE ? [r.message] : [],
		);
	const userRun = async () => notes(await emit("before_agent_start", { messageType: "user", prompt: "go" }));
	const command = async (name: Name, cmd: string, args: string) => {
		await pis
			.get(name)
			?.captured.commands.get(cmd)
			?.handler(args, base as never);
	};
	const compact = async () => {
		branch.push(entry({ type: "compaction", summary: "s", firstKeptEntryId: kept.id, tokensBefore: 1 }));
		await emit("session_compact", { reason: "threshold", willRetry: false, fromExtension: false });
	};
	/** All four siblings have state: a goal, a loop, an open desk decision and a summarized web result. */
	const withState = async () => {
		await emit("session_start", { reason: "startup" });
		await command("goal", "goal", "Ship it | tests pass");
		await command("loop", "loop", "5m check CI on main");
		await vi.advanceTimersByTimeAsync(SETTLE_DELAY_MS);
		const ask = pis.get("desk")?.captured.tools.get("desk");
		await ask?.execute?.(
			"t",
			{ action: "ask", question: "Which DB?" } as never,
			undefined as never,
			undefined as never,
			base as never,
		);
	};
	const loopTurn = () => {
		const send = pis.get("loop")?.pi.sendMessage as unknown as ReturnType<typeof vi.fn>;
		return send.mock.calls.map((call) => call[0]).find((m) => m.customType === LOOP_MESSAGE_TYPE);
	};
	/** A compaction from an earlier process: in the branch, with no event in this one. */
	const oldCompaction = async () => {
		branch.push(entry({ type: "compaction", summary: "s", firstKeptEntryId: kept.id, tokensBefore: 1 }));
	};
	return { emit, notes, userRun, compact, withState, loopTurn, oldCompaction };
}

describe("one state note for the four siblings", () => {
	for (const order of [
		["goal", "loop", "desk", "web"],
		["web", "desk", "loop", "goal"],
	] as Name[][]) {
		it(`sends one hidden note with four sections in order after a compaction, load order ${order.join(",")}`, async () => {
			const t = setup(order);
			await t.withState();
			expect(await t.userRun()).toEqual([]);
			await t.compact();
			const results = await t.emit("before_agent_start", { messageType: "user", prompt: "go" });
			expect(results).toHaveLength(1);
			const [note] = t.notes(results);
			expect(note.display).toBe(false);
			expect(note.details?.sections).toEqual(["goal", "loop", "desk", "web"]);
			expect(Array.from(note.content).length).toBeLessThanOrEqual(STATE_NOTE_LIMIT);
			const at = ["Goal: Ship it", "check CI on main", "Which DB?", "web tool output"].map((text) =>
				note.content.indexOf(text),
			);
			expect(at.every((i) => i >= 0)).toBe(true);
			expect([...at].sort((a, b) => a - b)).toEqual(at);
			expect(await t.userRun()).toEqual([]);
		});
	}

	it("gives no loop section to a loop turn, which has the prompt itself", async () => {
		const t = setup(["web", "desk", "goal", "loop"]);
		await t.withState();
		const turn = t.loopTurn();
		expect(turn).toBeDefined();
		await t.compact();
		const results = await t.emit("before_agent_start", {
			messageType: "custom",
			message: { role: "custom", ...turn },
		});
		const [note, ...more] = t.notes(results);
		expect(more).toEqual([]);
		expect(note.details?.sections).toEqual(["goal", "desk", "web"]);
		expect(await t.userRun()).toEqual([]);
	});

	for (const order of [
		["web", "goal", "loop", "desk"],
		["goal", "loop", "desk", "web"],
	] as Name[][]) {
		it(`gives the web section to the first run after a resume, load order ${order.join(",")}`, async () => {
			const t = setup(order);
			await t.oldCompaction();
			await t.emit("session_start", { reason: "resume" });
			const results = await t.emit("before_agent_start", { messageType: "user", prompt: "go" });
			expect(results).toHaveLength(1);
			expect(t.notes(results)[0].details?.sections).toEqual(["web"]);
			expect(await t.userRun()).toEqual([]);
		});
	}

	it("drops a due section at the session end: a reload does not run the old build", async () => {
		const t = setup(["goal", "loop", "desk", "web"]);
		await t.withState();
		await t.compact();
		await t.emit("session_shutdown");
		const reloaded = setup(["goal", "loop", "desk", "web"]);
		await reloaded.emit("session_start", { reason: "reload" });
		const results = await reloaded.emit("before_agent_start", { messageType: "user", prompt: "go" });
		const sections = reloaded.notes(results).flatMap((note) => note.details?.sections ?? []);
		expect(sections).not.toContain("desk");
		expect(sections).not.toContain("goal");
		expect(sections).not.toContain("loop");
	});
});
