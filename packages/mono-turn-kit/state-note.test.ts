import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
	KEEP_DUE,
	STATE_NOTE_CUT_MARKER,
	STATE_NOTE_LIMIT,
	STATE_NOTE_MESSAGE_TYPE,
	type StateNoteBuild,
	type StateNoteSource,
	stateNote,
} from "./index.js";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type Note = { customType: string; content: string; display: boolean; details?: { sections?: string[] } };

/**
 * A fake Pi runner, as Pi 1.8.0 emits `before_agent_start`: the handlers in
 * registration order, a new event object for each handler, one ctx for each emission.
 */
function createHost(sessionId = "s1") {
	const handlers: Array<{ type: string; fn: Handler }> = [];
	const makePi = (): ExtensionAPI =>
		({
			on: (type: string, fn: Handler) => {
				handlers.push({ type, fn });
			},
		}) as unknown as ExtensionAPI;
	const makeCtx = (): ExtensionContext =>
		({ sessionManager: { getSessionId: () => sessionId } }) as unknown as ExtensionContext;
	const emit = async (type: string, event: Record<string, unknown> = {}, ctx = makeCtx()) => {
		const out: unknown[] = [];
		for (const h of handlers.filter((x) => x.type === type)) {
			const result = await h.fn({ type, ...event }, ctx);
			if (result !== undefined) out.push(result);
		}
		return out;
	};
	/** One run: the messages of all `before_agent_start` handlers. */
	const run = async (ctx = makeCtx()): Promise<Note[]> =>
		((await emit("before_agent_start", { messageType: "user", prompt: "go" }, ctx)) as Array<{ message?: Note }>)
			.map((r) => r.message)
			.filter((m): m is Note => m !== undefined);
	return { makePi, makeCtx, emit, run };
}

/** One registrant `pi` for each source, in the given load order. */
function register(host: ReturnType<typeof createHost>, builds: Partial<Record<StateNoteSource, StateNoteBuild>>) {
	for (const [source, build] of Object.entries(builds) as Array<[StateNoteSource, StateNoteBuild]>) {
		stateNote(host.makePi()).provide(source, build);
	}
}

const ALL: Record<StateNoteSource, StateNoteBuild> = {
	goal: () => "GOAL TEXT",
	loop: () => "LOOP TEXT",
	desk: () => "DESK TEXT",
	web: () => "WEB TEXT",
};

describe("state note", () => {
	it("sends no message with no compaction or tree jump", async () => {
		const host = createHost();
		register(host, ALL);
		await host.emit("session_start");
		expect(await host.run()).toEqual([]);
	});

	for (const order of [
		["goal", "loop", "desk", "web"],
		["web", "desk", "loop", "goal"],
		["desk", "web", "goal", "loop"],
	] as StateNoteSource[][]) {
		it(`sends one hidden message with the four sections in order, load order ${order.join(",")}`, async () => {
			const host = createHost();
			register(host, Object.fromEntries(order.map((s) => [s, ALL[s]])));
			await host.emit("session_start");
			await host.emit("session_compact");
			const notes = await host.run();
			expect(notes).toHaveLength(1);
			const [note] = notes;
			expect(note.customType).toBe(STATE_NOTE_MESSAGE_TYPE);
			expect(note.display).toBe(false);
			expect(note.details?.sections).toEqual(["goal", "loop", "desk", "web"]);
			const at = ["GOAL TEXT", "LOOP TEXT", "DESK TEXT", "WEB TEXT"].map((t) => note.content.indexOf(t));
			expect(at.every((i) => i >= 0)).toBe(true);
			expect([...at].sort((a, b) => a - b)).toEqual(at);
			expect(Array.from(note.content).length).toBeLessThanOrEqual(STATE_NOTE_LIMIT);
			expect(await host.run()).toEqual([]);
		});
	}

	it("is due after a tree jump too", async () => {
		const host = createHost();
		register(host, { desk: ALL.desk });
		await host.emit("session_tree");
		const [note] = await host.run();
		expect(note.content).toContain("DESK TEXT");
	});

	it("leaves out a section that has nothing to say", async () => {
		const host = createHost();
		register(host, { goal: () => undefined, web: ALL.web });
		await host.emit("session_compact");
		const [note] = await host.run();
		expect(note.details?.sections).toEqual(["web"]);
		expect(await host.run()).toEqual([]);
	});

	it("gives a section that keeps due at the next run, and only that section", async () => {
		const host = createHost();
		let ready = false;
		register(host, { desk: () => (ready ? "DESK TEXT" : KEEP_DUE), web: ALL.web });
		await host.emit("session_compact");
		const [first, ...more] = await host.run();
		expect(more).toEqual([]);
		expect(first.details?.sections).toEqual(["web"]);
		ready = true;
		const [second] = await host.run();
		expect(second.details?.sections).toEqual(["desk"]);
	});

	it("sends one note in one run, also when a keep-due section could be built by a later registrant", async () => {
		const host = createHost();
		let calls = 0;
		register(host, {
			goal: () => (++calls === 1 ? KEEP_DUE : "GOAL TEXT"),
			loop: ALL.loop,
			desk: ALL.desk,
		});
		await host.emit("session_compact");
		const notes = await host.run();
		expect(notes).toHaveLength(1);
		expect(notes[0].details?.sections).toEqual(["loop", "desk"]);
		expect(calls).toBe(1);
		expect((await host.run())[0].details?.sections).toEqual(["goal"]);
	});

	it("sends a new note when one ctx object is used again, as a mock test does", async () => {
		const host = createHost();
		let ready = false;
		register(host, { goal: () => (ready ? "GOAL TEXT" : KEEP_DUE), web: ALL.web });
		const ctx = host.makeCtx();
		await host.emit("session_compact", {}, ctx);
		expect(await host.run(ctx)).toHaveLength(1);
		ready = true;
		expect((await host.run(ctx))[0].details?.sections).toEqual(["goal"]);
	});

	it("keeps a section due when its provider throws, and the other sections still go", async () => {
		const host = createHost();
		let fail = true;
		register(host, {
			goal: () => {
				if (fail) throw new Error("boom");
				return "GOAL TEXT";
			},
			web: ALL.web,
		});
		await host.emit("session_compact");
		expect((await host.run())[0].details?.sections).toEqual(["web"]);
		fail = false;
		expect((await host.run())[0].details?.sections).toEqual(["goal"]);
	});

	it("passes the ctx and the event of the run to each build", async () => {
		const host = createHost();
		const build = vi.fn(() => "GOAL TEXT");
		register(host, { goal: build });
		await host.emit("session_compact");
		const ctx = host.makeCtx();
		await host.run(ctx);
		expect(build).toHaveBeenCalledWith(ctx, expect.objectContaining({ messageType: "user" }));
	});

	it("makes a dueAtStart section due when it is first bound to a session", async () => {
		const host = createHost();
		stateNote(host.makePi()).provide("web", ALL.web, { dueAtStart: true });
		expect((await host.run())[0].details?.sections).toEqual(["web"]);
		expect(await host.run()).toEqual([]);
		// A reload drops the old hooks and makes a new registrant: it binds again, so the section is due again.
		const reloaded = createHost();
		stateNote(reloaded.makePi()).provide("web", ALL.web, { dueAtStart: true });
		expect(await reloaded.run()).toHaveLength(1);
	});

	it("keeps the due state of each session apart", async () => {
		const a = createHost("a");
		const b = createHost("b");
		register(a, { goal: () => "A GOAL" });
		register(b, { goal: () => "B GOAL" });
		await a.emit("session_compact");
		expect(await b.run()).toEqual([]);
		expect((await a.run())[0].content).toContain("A GOAL");
	});

	it("caps the note, keeps the start and the end of each long section, and does not cut a short one", async () => {
		const host = createHost();
		const long = (head: string, tail: string) => `${head}\n${"x".repeat(3000)}\n${tail}`;
		register(host, {
			goal: () => long("GOAL START", "GOAL RULE"),
			loop: () => long("LOOP START", "LOOP RULE"),
			desk: () => "DESK TEXT",
			web: () => "WEB TEXT, NOT CUT.",
		});
		await host.emit("session_compact");
		const [note] = await host.run();
		expect(Array.from(note.content).length).toBeLessThanOrEqual(STATE_NOTE_LIMIT);
		for (const text of ["GOAL START", "GOAL RULE", "LOOP START", "LOOP RULE", "DESK TEXT", "WEB TEXT, NOT CUT."]) {
			expect(note.content).toContain(text);
		}
		expect(note.content.split(STATE_NOTE_CUT_MARKER)).toHaveLength(3);
	});

	it("shares one state between two copies of the module", async () => {
		const host = createHost();
		vi.resetModules();
		const first = await import("./state-note.js");
		vi.resetModules();
		const second = await import("./state-note.js");
		expect(first.stateNote).not.toBe(second.stateNote);
		first.stateNote(host.makePi()).provide("goal", () => "GOAL TEXT");
		second.stateNote(host.makePi()).provide("web", () => second.KEEP_DUE);
		second.stateNote(host.makePi()).provide("desk", () => "DESK TEXT");
		await host.emit("session_compact");
		const notes = await host.run();
		expect(notes).toHaveLength(1);
		expect(notes[0].details?.sections).toEqual(["goal", "desk"]);
	});
});
