import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDesk } from "@hs1n/mono-desk-store";
import { SETTLE_DELAY_MS } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ASK_BACK_LABEL,
	BACK_LABEL,
	BLOCKED_LABEL,
	boardSnapshot,
	COMMAND_NAME,
	DESK_CLEAR_TEXT,
	DESK_SHORTCUT,
	DONE_LABEL,
	HELP_TEXT,
	NEXT_LABEL,
	OVERVIEW_LABEL,
	REOPEN_LABEL,
	SNOOZE_LABEL,
	TAKE_BACK_LABEL,
	TYPE_LABEL,
	WITHDRAW_LABEL,
} from "./command.js";
import extension from "./index.js";
import { ANSWER_MESSAGE_TYPE } from "./schema.js";
import { __resetDesk, __setUndoHold, WATCH_INTERVAL_MS, watcher } from "./watcher.js";

/** One watcher poll, then the turn scheduler's wait before it sends. */
const POLL_MS = WATCH_INTERVAL_MS + SETTLE_DELAY_MS;

let dir: string;
let path: string;

/** Answers each `ui.select` with the next picker; a picker gets the title and the options. */
type Picker = (title: string, options: string[]) => string | undefined;

function setup(sessionId = "me") {
	const { pi, captured } = createMockPi();
	extension(pi);
	const command = captured.commands.get(COMMAND_NAME);
	const tool = captured.tools.get("desk");
	if (!command || !tool?.execute) throw new Error("not registered");
	const ctx = createMockCtx({ hasUI: true, sessionId });
	vi.mocked(ctx.ui.confirm).mockResolvedValue(true);
	const titles: string[] = [];
	const menus: string[][] = [];
	const pickers: Picker[] = [];
	vi.mocked(ctx.ui.select).mockImplementation(async (title: string, options: string[]) => {
		titles.push(title);
		menus.push(options);
		return pickers.shift()?.(title, options);
	});
	const run = (args: string, ...picks: Picker[]) => {
		pickers.push(...picks);
		return command.handler(args, ctx as never);
	};
	const notes = () => vi.mocked(ctx.ui.notify).mock.calls.map((c) => [c[0], c[1]]);
	const call = (params: Record<string, unknown>) =>
		tool.execute("t", params as never, undefined as never, undefined as never, ctx as never);
	const fire = async (event: string) => {
		for (const h of captured.events.get(event) ?? []) await h({}, ctx);
	};
	return { command, ctx, run, notes, pi, call, fire, titles, menus, captured };
}

const pick =
	(prefix: string): Picker =>
	(_title, options) =>
		options.find((o) => o.startsWith(prefix));

async function other() {
	return openDesk({ path });
}

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "mono-desk-cmd-"));
	path = join(dir, "desk.db");
	await __resetDesk(path);
	// Delivery without the undo hold; the hold has its own tests.
	__setUndoHold(0);
});

afterEach(async () => {
	vi.useRealTimers();
	await __resetDesk();
	rmSync(dir, { recursive: true, force: true });
});

describe("/desk", () => {
	it("in the TUI, answers from the board and opens it again until closed", async () => {
		const desk = await other();
		desk.addDecision({ question: "Board?", options: ["A", "B"], source: "cli" });
		desk.addDecision({ question: "Next?", options: ["C"], source: "cli" });
		const { command, ctx } = setup();
		Object.assign(ctx, { mode: "tui" });
		// The third mount stands for the board closing itself once past undoing.
		const actions = [
			{ kind: "answer", id: 1, option: 1 },
			{ kind: "answer", id: 2, option: 0 },
			{ kind: "close", clear: true },
		];
		const seen: string[] = [];
		const custom = vi.fn(async (factory: (...args: unknown[]) => { render(w: number): string[] }) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			const board = factory({ requestRender: () => {} }, theme, {}, () => {});
			seen.push(board.render(80).join("\n"));
			return actions.shift();
		});
		Object.assign(ctx.ui, { custom });
		await command.handler("", ctx as never);
		// Open again after the first answer, closed after the last: no empty board to dismiss.
		expect(custom).toHaveBeenCalledTimes(3);
		expect(seen[0]).toContain("#1 Board?");
		expect(seen[1]).not.toContain("#1 Board?");
		expect(seen[1]).toContain("▸ #2 Next?");
		expect(desk.getDecision(1)).toMatchObject({ status: "decided", answer: "B", answeredBy: "user" });
		expect(desk.getDecision(2).answer).toBe("C");
		expect(vi.mocked(ctx.ui.notify).mock.calls.at(-1)?.[0]).toBe(DESK_CLEAR_TEXT);
	});

	it("in the TUI, records a typed answer and a withdrawal from the board, and skips both on cancel", async () => {
		const desk = await other();
		desk.addDecision({ question: "Typed?", options: ["A"], source: "cli" });
		desk.addDecision({ question: "Gone?", options: ["A"], source: "cli" });
		const { command, ctx } = setup();
		Object.assign(ctx, { mode: "tui" });
		vi.mocked(ctx.ui.input).mockResolvedValueOnce("").mockResolvedValueOnce("Neither, use C");
		vi.mocked(ctx.ui.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		// Each cancel leaves the decision open, and the board mounts again.
		const actions = [
			{ kind: "type", id: 1 },
			{ kind: "type", id: 1 },
			{ kind: "withdraw", id: 2 },
			{ kind: "withdraw", id: 2 },
			{ kind: "close" },
		];
		const custom = vi.fn(async () => actions.shift());
		Object.assign(ctx.ui, { custom });
		await command.handler("", ctx as never);
		expect(custom).toHaveBeenCalledTimes(5);
		expect(desk.getDecision(1)).toMatchObject({ status: "decided", answer: "Neither, use C", answeredBy: "user" });
		expect(desk.getDecision(2).status).toBe("withdrawn");
		// The confirm names the question, so w cannot take the wrong one quietly.
		expect(vi.mocked(ctx.ui.confirm).mock.calls[0]?.[0]).toBe('Withdraw #2? "Gone?"');
		desk.close();
	});

	it("in the TUI, says what a revision changed: the question it answered and a moved recommendation", async () => {
		const desk = await other();
		const d = desk.addDecision({
			question: "Ship?",
			options: ["Ship it", "Hold"],
			recommended: "Hold",
			source: "cli",
		});
		const asked = desk.askBack(d.id, "Why hold?");
		desk.markAskedBackDelivered(d.id, asked.askedBackAt ?? "");
		desk.reviseDecision(d.id, { recommended: "Ship it", context: "CI is green now." });
		const { command, ctx } = setup();
		Object.assign(ctx, { mode: "tui" });
		const seen: string[] = [];
		const custom = vi.fn(async (factory: (...args: unknown[]) => { render(w: number): string[] }) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			seen.push(
				factory({ requestRender: () => {} }, theme, {}, () => {})
					.render(200)
					.join("\n"),
			);
			return { kind: "close" };
		});
		Object.assign(ctx.ui, { custom });
		await command.handler("", ctx as never);
		expect(seen[0]).toContain(
			'revised just now (after you asked "Why hold?"; recommendation "Hold" → "Ship it"; context changed)',
		);
		desk.close();
	});

	it("in the TUI, takes an answer back with u, and shows it under Today", async () => {
		const desk = await other();
		desk.addDecision({ question: "Oops?", options: ["A", "B"], source: "cli" });
		const { command, ctx } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [{ kind: "answer", id: 1, option: 0 }, { kind: "undo", id: 1 }, { kind: "close" }];
		const seen: string[] = [];
		const custom = vi.fn(
			async (factory: (...args: unknown[]) => { render(w: number): string[]; handleInput(d: string): void }) => {
				const theme = {
					fg: (_c: string, t: string) => t,
					bg: (_c: string, t: string) => t,
					bold: (t: string) => t,
				};
				const board = factory({ requestRender: () => {} }, theme, {}, () => {});
				seen.push(board.render(100).join("\n"));
				return actions.shift();
			},
		);
		Object.assign(ctx.ui, { custom });
		await command.handler("", ctx as never);
		expect(seen[1]).toContain("✓ Answered #1 → A  u undo");
		expect(seen[2]).toContain("▸ #1 Oops?");
		expect(desk.getDecision(1)).toMatchObject({ status: "open" });
		expect(desk.getDecision(1).answer).toBeUndefined();
		expect(vi.mocked(ctx.ui.notify).mock.calls.map((c) => c[0])).toContain(
			"#1 is open again. The asking session was not told.",
		);
	});

	it("in the TUI, snoozes a decision with s for an hour, and brings it back", async () => {
		const desk = await other();
		desk.addDecision({ question: "Later?", source: "cli" });
		const { command, ctx } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [{ kind: "snooze", id: 1 }, { kind: "close" }, { kind: "snooze", id: 1 }, { kind: "close" }];
		const custom = vi.fn(async () => actions.shift());
		Object.assign(ctx.ui, { custom });
		await command.handler("", ctx as never);
		const until = desk.getDecision(1).snoozedUntil;
		expect(until).toBeDefined();
		expect(Date.parse(until ?? "") - Date.now()).toBeGreaterThan(59 * 60 * 1000);
		await command.handler("", ctx as never);
		expect(desk.getDecision(1).snoozedUntil).toBeUndefined();
		const notes = vi.mocked(ctx.ui.notify).mock.calls.map((c) => String(c[0]));
		expect(notes[0]).toMatch(/^Snoozed #1 until .*the footer leaves it out until then\.$/);
		expect(notes[1]).toBe("#1 is back on the desk.");
	});

	it("in the TUI, asks the asking session a question with c, and the decision stays open", async () => {
		const desk = await other();
		desk.registerSession({ id: "a1", role: "api", status: "idle" });
		desk.addDecision({ question: "Ship?", source: "pi:a1" });
		const { command, ctx } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [{ kind: "askBack", id: 1 }, { kind: "close" }];
		const seen: string[] = [];
		const custom = vi.fn(async (factory: (...args: unknown[]) => { render(w: number): string[] }) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			seen.push(
				factory({ requestRender: () => {} }, theme, {}, () => {})
					.render(120)
					.join("\n"),
			);
			return actions.shift();
		});
		Object.assign(ctx.ui, { custom });
		vi.mocked(ctx.ui.input).mockResolvedValue("  What breaks if we wait?  ");
		await command.handler("", ctx as never);
		expect(vi.mocked(ctx.ui.input).mock.calls[0]?.[0]).toBe("Your question to api about #1: Ship?");
		expect(desk.getDecision(1)).toMatchObject({ status: "open", askedBack: "What breaks if we wait?" });
		expect(seen[1]).toContain('You asked just now: "What breaks if we wait?". Waiting for');
		expect(vi.mocked(ctx.ui.notify).mock.calls.at(-1)?.[0]).toContain("Sent your question to");
	});

	it("in the TUI, lists first the decision whose asking agent is stopped and waits", async () => {
		const desk = await other();
		desk.registerSession({ id: "w1", role: "busy", status: "working" });
		desk.registerSession({ id: "i1", role: "stuck", status: "idle" });
		desk.addDecision({ question: "From busy?", source: "pi:w1" });
		desk.addDecision({ question: "From stuck?", source: "pi:i1" });
		const { command, ctx } = setup();
		Object.assign(ctx, { mode: "tui" });
		const seen: string[] = [];
		const custom = vi.fn(async (factory: (...args: unknown[]) => { render(w: number): string[] }) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			seen.push(
				factory({ requestRender: () => {} }, theme, {}, () => {})
					.render(120)
					.join("\n"),
			);
			return { kind: "close" };
		});
		Object.assign(ctx.ui, { custom });
		await command.handler("", ctx as never);
		expect(seen[0]).toMatch(/▸ #2 From stuck\? .*stuck · now · stopped *\n +#1 From busy\?/);
		expect(seen[0]).toContain("its agent's turn ended: answering lets it go on");
	});

	it("opens the same desk from the alt+k shortcut", async () => {
		const desk = await other();
		desk.addDecision({ question: "Shortcut?", source: "cli" });
		const { captured, ctx, menus } = setup();
		const shortcut = captured.shortcuts.get(DESK_SHORTCUT);
		expect(shortcut).toBeDefined();
		await shortcut?.handler(ctx as never);
		expect(menus[0]?.[0]).toBe("#1 Shortcut? · cli (external) · now");
	});

	it("lists open decisions by id with cleaned text, and answers with the stored option as the user", async () => {
		const { run, titles, menus, notes } = setup();
		const desk = await other();
		desk.registerSession({ id: "a", role: "api", status: "working" });
		desk.addDecision({
			question: "DB?\u001b[2J",
			options: ["Postgres", "SQL\u200bite"],
			source: "pi:a",
			context: "for api",
		});
		desk.addDecision({ question: "DB?\u001b[2J", source: "cli" });
		await run("", pick("#1"), pick("2."), () => undefined);
		expect(menus[0]).toEqual([
			"#1 DB? [2J · api · now",
			"#2 DB? [2J · cli (external) · now",
			`${OVERVIEW_LABEL} (0 workstreams, 1 session)`,
		]);
		expect(titles[1].split("\n")[0]).toMatch(/^Decision #1 from api, (just now|\d+m ago)$/);
		expect(titles[1]).toContain("Context: for api");
		expect(menus[1]).toEqual([
			"1. Postgres",
			"2. SQLite",
			TYPE_LABEL,
			WITHDRAW_LABEL,
			ASK_BACK_LABEL,
			SNOOZE_LABEL,
			BACK_LABEL,
		]);
		expect(desk.getDecision(1)).toMatchObject({ status: "decided", answer: "SQL\u200bite", answeredBy: "user" });
		expect(notes()[0]).toEqual(["Answered #1. The asking session gets it in 10 seconds.", "info"]);
		expect(titles.join("\n")).not.toContain("\u001b");
		desk.close();
	});

	it("records nothing when the asker revised the decision while the user chose, and shows it again", async () => {
		const desk = await other();
		desk.addDecision({ question: "Which DB?", options: ["Postgres", "SQLite"], source: "cli" });
		const { run, notes, menus } = setup();
		await run(
			"",
			pick("#1"),
			(_t, options) => {
				// The asker swaps the options while this dialog is open.
				desk.reviseDecision(1, { options: ["MySQL", "Postgres"] });
				return options.find((o) => o.startsWith("2."));
			},
			() => BACK_LABEL,
			() => undefined,
		);
		expect(desk.getDecision(1).status).toBe("open");
		expect(notes()[0]).toEqual(["#1 changed while you chose: nothing was recorded. Look at it again.", "warning"]);
		expect(menus[2]?.slice(0, 2)).toEqual(["1. MySQL", "2. Postgres"]);
		desk.close();
	});

	it("in the TUI, quotes back a typed answer that a revision meanwhile kept from being recorded", async () => {
		const desk = await other();
		desk.addDecision({ question: "Which DB?", options: ["Postgres", "SQLite"], source: "cli" });
		const { command, ctx, notes } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [{ kind: "type", id: 1 }, { kind: "close" }];
		const custom = vi.fn(async (factory: (...args: unknown[]) => unknown) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			factory({ requestRender: () => {} }, theme, {}, () => {});
			return actions.shift();
		});
		const input = vi.fn(async () => {
			// The asker revises it while the user types.
			desk.reviseDecision(1, { context: "SQLite is out" });
			return "Postgres, on Friday";
		});
		Object.assign(ctx.ui, { custom, input });
		await command.handler("", ctx as never);
		expect(desk.getDecision(1).status).toBe("open");
		expect(notes()[0]?.[0]).toBe(
			'#1 changed while you chose: nothing was recorded. Look at it again. Your answer was "Postgres, on Friday".',
		);
		desk.close();
	});

	it("in the TUI, records nothing for a board choice on a decision revised since the board showed it", async () => {
		const desk = await other();
		desk.addDecision({ question: "Which DB?", options: ["Postgres", "SQLite"], source: "cli" });
		const { command, ctx, notes } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [{ kind: "answer", id: 1, option: 1 }, { kind: "close" }];
		const custom = vi.fn(async (factory: (...args: unknown[]) => unknown) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			factory({ requestRender: () => {} }, theme, {}, () => {});
			// Revised after the board showed it, before the key reached the desk.
			if (actions.length === 2) desk.reviseDecision(1, { options: ["MySQL", "Postgres"] });
			return actions.shift();
		});
		Object.assign(ctx.ui, { custom });
		await command.handler("", ctx as never);
		expect(desk.getDecision(1).status).toBe("open");
		expect(notes()[0]?.[0]).toContain("changed while you chose");
		desk.close();
	});

	it("in the TUI, edits a workstream as the user: next, blocked on (and back), done", async () => {
		const desk = await other();
		desk.upsertWorkstream("api", { status: "active" }, { by: "agent", source: "pi:s1" });
		const { command, ctx, notes } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [
			{ kind: "workstream", name: "api", edit: "next" },
			{ kind: "workstream", name: "api", edit: "next" },
			{ kind: "workstream", name: "api", edit: "blocked" },
			{ kind: "workstream", name: "api", edit: "blocked" },
			{ kind: "workstream", name: "api", edit: "blocked" },
			{ kind: "workstream", name: "gone", edit: "next" },
			{ kind: "workstream", name: "api", edit: "done" },
			{ kind: "close" },
		];
		const custom = vi.fn(async (factory: (...args: unknown[]) => unknown) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			factory({ requestRender: () => {} }, theme, {}, () => {});
			return actions.shift();
		});
		Object.assign(ctx.ui, { custom });
		vi.mocked(ctx.ui.input)
			.mockResolvedValueOnce("write the migration")
			// Enter on an empty field cancels: nothing is cleared by accident.
			.mockResolvedValueOnce("")
			.mockResolvedValueOnce("DBA")
			.mockResolvedValueOnce("-")
			// `-` on a workstream no longer blocked changes nothing, and says so.
			.mockResolvedValueOnce("-");
		await command.handler("", ctx as never);
		const w = desk.listWorkstreams({ includeDone: true })[0];
		expect(w).toMatchObject({ name: "api", status: "done", next: "write the migration", source: "pi:s1" });
		expect(w?.blockedOn).toBeUndefined();
		const events = desk.listWorkstreamEvents("2000-01-01T00:00:00.000Z");
		expect(events.map((e) => [e.by, e.statusTo])).toEqual([
			["agent", "active"],
			["user", "active"],
			["user", "blocked"],
			["user", "active"],
			["user", "done"],
		]);
		expect(notes().map((n) => n[0])).toEqual([
			'Updated "api" [active] · next: "write the migration".',
			'Updated "api" [blocked] · next: "write the migration" · blocked on: "DBA".',
			'Updated "api" [active] · next: "write the migration".',
			'Nothing changed: "api" [active] · next: "write the migration".',
			'"gone" is no longer on the desk: nothing was changed.',
			'Updated "api" [done] · next: "write the migration".',
		]);
		expect(vi.mocked(ctx.ui.input).mock.calls[1]?.[0]).toBe(
			'Next step for "api" (now: "write the migration"; type - to clear it)',
		);
		desk.close();
	});

	it("in the TUI, asks a workstream's session a question with c", async () => {
		const desk = await other();
		desk.registerSession({ id: "s1", role: "api", status: "working" });
		desk.upsertWorkstream("api", { status: "active", reply: "Schema is done." }, { by: "agent", source: "pi:s1" });
		const { command, ctx, notes } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [
			{ kind: "workstream", name: "api", edit: "ask" },
			{ kind: "workstream", name: "api", edit: "ask" },
			{ kind: "close" },
		];
		const custom = vi.fn(async (factory: (...args: unknown[]) => unknown) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			factory({ requestRender: () => {} }, theme, {}, () => {});
			return actions.shift();
		});
		Object.assign(ctx.ui, { custom });
		vi.mocked(ctx.ui.input).mockResolvedValueOnce("").mockResolvedValueOnce("Can it ship Friday?");
		await command.handler("", ctx as never);
		expect(vi.mocked(ctx.ui.input).mock.calls[0]?.[0]).toBe(
			'Ask the "api" session (it last replied "Schema is done.")',
		);
		expect(desk.getWorkstream("api").asked).toBe("Can it ship Friday?");
		expect(notes().map((n) => n[0])).toEqual(['Asked the "api" session. Its reply shows on the workstream.']);
		desk.close();
	});

	it("in the TUI, takes back a question with c when no session is left to answer it", async () => {
		const desk = await other();
		desk.upsertWorkstream("api", { status: "active" }, { by: "agent", source: "pi:gone" });
		desk.askWorkstream("api", "Can it ship Friday?");
		const { command, ctx, notes } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [{ kind: "workstream", name: "api", edit: "ask" }, { kind: "close" }];
		const custom = vi.fn(async (factory: (...args: unknown[]) => unknown) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			factory({ requestRender: () => {} }, theme, {}, () => {});
			return actions.shift();
		});
		Object.assign(ctx.ui, { custom });
		vi.mocked(ctx.ui.confirm).mockResolvedValueOnce(true);
		await command.handler("", ctx as never);
		expect(vi.mocked(ctx.ui.confirm).mock.calls[0]).toEqual([
			'Take back your question about "api"?',
			'"Can it ship Friday?"',
		]);
		expect(desk.getWorkstream("api").asked).toBeUndefined();
		expect(notes().map((n) => n[0])).toEqual(['Took back your question about "api".']);
		desk.close();
	});

	it("in the TUI, opens on a workstream that replied, unless something waits to be decided", async () => {
		const desk = await other();
		desk.upsertWorkstream("api", { status: "active" }, { by: "agent", source: "pi:s1" });
		desk.upsertWorkstream("web", { status: "active" }, { by: "agent", source: "pi:s1" });
		const opened = async (): Promise<string> => {
			const { command, ctx } = setup();
			Object.assign(ctx, { mode: "tui" });
			let first = "";
			const custom = vi.fn(async (factory: (...args: unknown[]) => unknown) => {
				const theme = {
					fg: (_c: string, t: string) => t,
					bg: (_c: string, t: string) => t,
					bold: (t: string) => t,
				};
				const board = factory({ requestRender: () => {} }, theme, {}, () => {}) as { render(w: number): string[] };
				first = board.render(100).join("\n");
				return { kind: "close" };
			});
			Object.assign(ctx.ui, { custom });
			await command.handler("", ctx as never);
			return first;
		};
		const take = vi.spyOn(watcher, "takeUnreadReplies").mockReturnValue(["api"]);
		expect(await opened()).toContain("▸ active  api");
		desk.addDecision({ question: "Ship?", source: "pi:s1" });
		expect(await opened()).not.toContain("Workstreams:");
		take.mockRestore();
		desk.close();
	});

	it("outside the TUI, /desk reads the replies kept in the footer", async () => {
		const take = vi.spyOn(watcher, "takeUnreadReplies").mockReturnValue([]);
		const { command, ctx } = setup();
		await command.handler("", ctx as never);
		expect(take).toHaveBeenCalledTimes(1);
		take.mockRestore();
	});

	it("types an answer, treats an empty input as cancel, and withdraws", async () => {
		const { run, ctx } = setup();
		const desk = await other();
		desk.addDecision({ question: "Name?", source: "cli" });
		desk.addDecision({ question: "Drop?", source: "cli" });
		vi.mocked(ctx.ui.input).mockResolvedValueOnce("  ").mockResolvedValueOnce("Atlas");
		await run("", pick("#1"), pick(TYPE_LABEL), pick(TYPE_LABEL), pick("#2"), pick(WITHDRAW_LABEL), () => undefined);
		expect(desk.getDecision(1)).toMatchObject({ status: "decided", answer: "Atlas", answeredBy: "user" });
		expect(desk.getDecision(2)).toMatchObject({ status: "withdrawn", withdrawnBy: "user" });
		desk.close();
	});

	it("says so when the decision was resolved elsewhere while the dialog was open", async () => {
		const { run, notes } = setup();
		const desk = await other();
		desk.addDecision({ question: "Ship?", options: ["yes"], source: "cli" });
		await run("", pick("#1"), (_t, options) => {
			desk.answerDecision(1, "no", "user");
			return options[0];
		});
		expect(desk.getDecision(1).answer).toBe("no");
		expect(notes()[0][1]).toBe("warning");
		expect(notes()[0][0]).toContain("resolved elsewhere");
		desk.close();
	});

	it("keeps the decision open and shows it again when the store refuses a too-long answer", async () => {
		const { run, ctx, notes, menus } = setup();
		const desk = await other();
		desk.addDecision({ question: "Long?", source: "cli" });
		vi.mocked(ctx.ui.input).mockResolvedValueOnce("x".repeat(2001));
		await run("", pick("#1"), pick(TYPE_LABEL), pick(BACK_LABEL), () => undefined);
		expect(desk.getDecision(1).status).toBe("open");
		expect(notes()[0][0]).toContain("longer than 2000");
		expect(notes()[0][0]).not.toContain("resolved elsewhere");
		expect(menus[2]).toContain(BACK_LABEL); // the decision again
		desk.close();
	});

	it("says when the asking session is gone, as after /new", async () => {
		const { run, titles, notes } = setup();
		const desk = await other();
		desk.addDecision({ question: "Old?", source: "pi:ended" });
		await run("", pick("#1"), pick(WITHDRAW_LABEL), () => undefined);
		expect(titles[1]).toContain("Decision #1 from an ended session");
		expect(titles[1]).toContain("It gets your answer when that session is resumed.");
		expect(notes()[0][0]).toBe("Withdrew #1. The asking session gets it when it is resumed.");
		desk.close();
	});

	it("calls a stale session an ended session in /desk and the tool", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
		const desk = await other();
		desk.registerSession({ id: "dead", role: "api", status: "working" });
		desk.addDecision({ question: "Stale?", source: "pi:dead" });
		desk.close();
		vi.setSystemTime(new Date("2026-01-01T12:00:31Z"));
		const { run, titles, menus, notes, call } = setup("me");
		const toolResult = await call({ action: "list" });
		const toolText = (toolResult.content[0] as { text: string }).text;
		expect(toolText).toContain("from: an ended session");
		expect(toolText).not.toContain('the "api" session');
		await run("", pick("#1"), pick(WITHDRAW_LABEL), () => undefined);
		expect(menus[0]).toEqual(["#1 Stale? · an ended session · now", `${OVERVIEW_LABEL} (0 workstreams, 0 sessions)`]);
		expect(titles[1]).toContain("Decision #1 from an ended session");
		expect(titles[1]).toContain("It gets your answer when that session is resumed.");
		expect(notes()[0]).toEqual(["Withdrew #1. The asking session gets it when it is resumed.", "info"]);
	});

	it("calls this session's own source ended in /desk and the tool when its session row is stale", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
		const desk = await other();
		desk.registerSession({ id: "me", role: "api", status: "working" });
		desk.addDecision({ question: "Mine?", source: "pi:me" });
		desk.close();
		vi.setSystemTime(new Date("2026-01-01T12:00:31Z"));
		const { run, titles, menus, notes, call } = setup("me");
		const toolResult = await call({ action: "list" });
		const toolText = (toolResult.content[0] as { text: string }).text;
		expect(toolText).toContain("from: an ended session");
		expect(toolText).not.toContain("from: this session");
		await run("", pick("#1"), pick(WITHDRAW_LABEL), () => undefined);
		expect(menus[0]).toEqual(["#1 Mine? · an ended session · now", `${OVERVIEW_LABEL} (0 workstreams, 0 sessions)`]);
		expect(titles[1]).toContain("Decision #1 from an ended session");
		expect(titles[1]).toContain("It gets your answer when that session is resumed.");
		expect(notes()[0]).toEqual(["Withdrew #1. The asking session gets it when it is resumed.", "info"]);
	});

	it("strips ESC, BEL, format characters and variation selectors from /desk and tool text", async () => {
		const { run, titles, menus, notes, call } = setup("me");
		const desk = await other();
		desk.registerSession({ id: "a", role: "api", status: "working" });
		desk.addDecision({
			question: "Q\u001b[2J\u0007\u200b\u202e\ufe0f",
			options: ["A\u001b\u0007\u200b\ufe0f"],
			source: "pi:a",
			requester: "R\u202e\u200b\ufe0f",
			context: "C\u001b\u200b\u202e\ufe0f",
			workstream: "W\u0007\u200b\ufe0f",
		});
		desk.upsertWorkstream("ws\u001b[2J\u200b\ufe0f", {
			status: "blocked",
			next: "n\u202e\u0007",
			blockedOn: "b\u200b\ufe0f",
		});
		const forbidden = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|\p{Cf}|\p{Variation_Selector}/u;
		const toolResult = await call({ action: "list" });
		const toolText = (toolResult.content[0] as { text: string }).text;
		expect(toolText).not.toMatch(forbidden);
		expect(toolText).toContain('#1 [open] "Q [2J');
		expect(toolText).toContain('options: "A');
		expect(toolText).toContain('context: "C');
		expect(toolText).toContain('requester: "R');
		expect(toolText).toContain('workstream: "W');
		expect(toolText).toContain('"ws [2J" [blocked]');
		await run("", pick("#1"), pick(BACK_LABEL), () => undefined);
		expect(menus[0][0]).toBe("#1 Q [2J · api · now");
		expect(menus[0].join("\n")).not.toMatch(forbidden);
		expect(titles[1]).not.toMatch(forbidden);
		expect(titles[1]).toContain("Decision #1 from api");
		expect(titles[1]).toContain("Q [2J");
		expect(titles[1]).toContain("Context: C");
		expect(titles[1]).toContain('requester: "R');
		expect(titles[1]).toContain('workstream: "W');
		expect(menus[1][0]).toBe("1. A");
		expect(menus[1].join("\n")).not.toMatch(forbidden);
		await run("", pick(OVERVIEW_LABEL));
		const overview = notes()[0][0];
		expect(overview).not.toMatch(forbidden);
		expect(overview).toContain("ws [2J");
		expect(overview).toContain("next: n");
		expect(overview).toContain("blocked on: b");
		desk.close();
	});

	it("in a dialog host, changes a workstream and asks its session from the overview", async () => {
		const { run, notes, fire, ctx, menus, titles } = setup();
		await fire("session_start");
		const desk = await other();
		desk.registerSession({ id: "a", role: "web", status: "idle" });
		desk.upsertWorkstream("api", { next: "schema" }, { by: "agent", source: "pi:a" });
		vi.mocked(ctx.ui.input).mockResolvedValueOnce("tests").mockResolvedValueOnce("Ship Friday?");
		// Nothing to decide: the overview, then the list; Back returns to it, escape leaves.
		await run("", pick("api"), pick(NEXT_LABEL), pick("api"), pick("Ask the"), pick("api"), pick(BACK_LABEL));
		expect(menus[0]).toEqual(["api · active · next: schema"]);
		expect(titles[1]).toBe('Workstream "api"');
		expect(menus[1]).toEqual([NEXT_LABEL, BLOCKED_LABEL, DONE_LABEL, 'Ask the "web" session', BACK_LABEL]);
		expect(desk.getWorkstream("api")).toMatchObject({ next: "tests", asked: "Ship Friday?" });
		expect(menus).toHaveLength(7);
		expect(notes()[0][0]).toContain("Nothing to decide.");
		// With no session left, the change offered is taking the question back.
		desk.removeSession("a");
		await run("", pick("api"), pick(TAKE_BACK_LABEL));
		expect(menus.at(-2)).toContain(TAKE_BACK_LABEL);
		expect(desk.getWorkstream("api").asked).toBeUndefined();
		// Names that read the same once cleaned stay two choices, and only the picked one changes.
		desk.upsertWorkstream("api\u200b", { next: "tests" });
		await run("", pick("api · active · next: tests (2)"), pick(DONE_LABEL));
		expect(menus.at(-3)?.filter((m) => m.startsWith("api · active · next: tests"))).toHaveLength(2);
		// The look-alike was written last, so it lists first with the plain label.
		expect(desk.getWorkstream("api").status).toBe("done");
		expect(desk.getWorkstream("api\u200b").status).toBe("active");
		// Done today, it stays a choice: only reopen (or ask), and reopen asks first.
		vi.mocked(ctx.ui.confirm).mockResolvedValueOnce(true);
		await run("", pick("api · done"), pick(REOPEN_LABEL));
		expect(menus.at(-2)?.slice(0, 1)).toEqual([REOPEN_LABEL]);
		expect(desk.getWorkstream("api").status).toBe("active");
		desk.close();
	});

	it("lists the workstreams done today last on the board, and d on one reopens it", async () => {
		const desk = await other();
		desk.upsertWorkstream("api", { status: "done" });
		desk.upsertWorkstream("web", { status: "active" });
		expect(boardSnapshot(desk, "s1").workstreams.map((w) => [w.name, w.status])).toEqual([
			["web", "active"],
			["api", "done"],
		]);
		const { command, ctx } = setup();
		Object.assign(ctx, { mode: "tui" });
		const actions = [{ kind: "workstream", name: "api", edit: "done" }, { kind: "close" }];
		const custom = vi.fn(async (factory: (...args: unknown[]) => unknown) => {
			const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
			factory({ requestRender: () => {} }, theme, {}, () => {});
			return actions.shift();
		});
		Object.assign(ctx.ui, { custom });
		vi.mocked(ctx.ui.confirm).mockResolvedValueOnce(true);
		await command.handler("", ctx as never);
		expect(vi.mocked(ctx.ui.confirm).mock.calls[0]?.[0]).toBe('Reopen "api"?');
		expect(desk.getWorkstream("api").status).toBe("active");
		desk.close();
	});

	it("clears what a workstream waits on when the user marks it done", async () => {
		const { run, fire, ctx } = setup();
		await fire("session_start");
		const desk = await other();
		desk.upsertWorkstream("api", { status: "blocked", blockedOn: "legal review" });
		desk.addDecision({ question: "Which DB?", options: ["A"], source: "cli", workstream: "api" });
		await run("", pick("Workstreams"), pick("api"), pick(DONE_LABEL));
		// The confirm says its decision stays open.
		expect(vi.mocked(ctx.ui.confirm).mock.calls.at(-1)?.[1]).toContain("1 decision on it stays open.");
		expect(desk.getWorkstream("api")).toMatchObject({ status: "done" });
		expect(desk.getWorkstream("api").blockedOn).toBeUndefined();
		// Still on the board today, so a done by mistake can be reopened.
		expect(boardSnapshot(desk, "s1").workstreams.map((w) => w.name)).toEqual(["api"]);
		desk.close();
	});

	it("in a dialog host with decisions, leaves after the overview's workstream list", async () => {
		const { run, fire, menus } = setup();
		await fire("session_start");
		const desk = await other();
		desk.upsertWorkstream("api", { next: "schema" });
		desk.addDecision({ question: "q", source: "cli" });
		await run("", pick(OVERVIEW_LABEL), () => undefined, pick("#1"));
		expect(menus).toHaveLength(2);
		desk.close();
	});

	it("shows the workstreams, blocked first, with next step, blocker and date, and the sessions", async () => {
		const { run, notes, fire } = setup();
		await fire("session_start");
		const desk = await other();
		desk.upsertWorkstream("web", { next: "tests" });
		desk.upsertWorkstream("api\u001b[2J", { status: "blocked", blockedOn: "Bob", next: "ask" });
		desk.addDecision({ question: "q", source: "cli" });
		await run("", pick(OVERVIEW_LABEL));
		const [text] = notes()[0];
		expect(text).toContain("Desk: 1 to decide · 2 workstreams · 1 session");
		expect(text).toContain("* test-cwd     ready       · this session\n");
		expect(text).toMatch(/blocked api \[2J · next: ask · blocked on: Bob · updated just now\n {2}active {2}web/);
		expect(text).not.toContain("\u001b");
		desk.close();
	});

	it("shows the overview at once when nothing waits", async () => {
		const { run, notes, ctx } = setup();
		await run("");
		expect(ctx.ui.select).not.toHaveBeenCalled();
		expect(notes()[0][0]).toContain("Nothing to decide.");
	});

	it("wakes this session when the user answers its own decision here, once", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
		const { run, call, fire, pi } = setup("me");
		await fire("session_start");
		await call({ action: "ask", question: "Mine?", options: ["go"] });
		const list = await call({ action: "list" });
		expect((list.content[0] as { text: string }).text).toContain("from: this session");
		await run("", pick("#1"), pick("1."), () => undefined);
		await vi.advanceTimersByTimeAsync(POLL_MS);
		const sent = vi.mocked(pi.sendMessage).mock.calls;
		expect(sent).toHaveLength(1);
		expect(sent[0][0]).toMatchObject({ customType: ANSWER_MESSAGE_TYPE });
		expect(sent[0][0].content).toContain('#1 "Mine?" → "go" (recorded as the user\'s, through /desk)');
		await vi.advanceTimersByTimeAsync(POLL_MS * 2);
		expect(sent).toHaveLength(1);
	});

	it("completes role and wrap", () => {
		const { command } = setup();
		expect(command.getArgumentCompletions?.("ro")).toEqual([expect.objectContaining({ value: "role" })]);
		expect(command.getArgumentCompletions?.("wr")).toEqual([expect.objectContaining({ value: "wrap" })]);
		expect(command.getArgumentCompletions?.("be")).toEqual([expect.objectContaining({ value: "bell" })]);
		expect(command.getArgumentCompletions?.("se")).toBeNull();
		expect(command.getArgumentCompletions?.("x")).toBeNull();
	});

	it("turns the bell off and on for every session, and says which it is", async () => {
		const { run, notes } = setup();
		await run("bell off");
		expect((await other()).getMark("quiet")).toBeDefined();
		await run("bell");
		await run("bell on");
		expect((await other()).getMark("quiet")).toBeUndefined();
		expect(notes().map((n) => n[0])).toEqual([
			expect.stringContaining("The desk bell is off"),
			expect.stringContaining("The desk bell is off"),
			expect.stringContaining("The desk bell is on"),
		]);
		await run("bell loud");
		expect(notes().at(-1)?.[1]).toBe("warning");
	});

	it("explains each form and the board's keys with /desk help, and completes it", async () => {
		const { command, ctx, notes } = setup();
		await command.handler("help", ctx as never);
		expect(notes()).toEqual([[HELP_TEXT, "info"]]);
		expect(HELP_TEXT).toContain("/desk wrap: before you stop for the day");
		expect(command.getArgumentCompletions?.("he")).toEqual([expect.objectContaining({ value: "help" })]);
	});

	it("reports bad arguments and errors without throwing", async () => {
		const { run, notes } = setup();
		await run("setup");
		expect(notes()[0]).toEqual([
			"usage: /desk, /desk role <name>, /desk bell [on|off], /desk wrap, /desk doctor, /desk export [<workstream>], /desk help",
			"warning",
		]);
	});

	it("does nothing without a UI", async () => {
		const { command } = setup();
		const ctx = createMockCtx({ hasUI: false });
		await command.handler("", ctx as never);
		expect(ctx.ui.notify).not.toHaveBeenCalled();
	});
});
