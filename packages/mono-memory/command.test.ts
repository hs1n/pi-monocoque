import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clean, type NewMemoryEntry, openMemory } from "@hs1n/mono-memory-store";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACK_LABEL, COMMAND_NAME, DELETE_LABEL, FULL_TEXT_LABEL, USAGE } from "./command.js";
import extension from "./index.js";
import { __resetMemory, DATA_NOTE } from "./memory.js";

let dir: string;
let path: string;

/** Answers each `ui.select` with the next picker; a picker gets the title and the options. */
type Picker = (title: string, options: string[]) => string | undefined | Promise<string | undefined>;

function setup(sessionId = "sess-secret-123") {
	const { pi, captured } = createMockPi();
	extension(pi);
	const command = captured.commands.get(COMMAND_NAME);
	if (!command) throw new Error("command not registered");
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
	return { command, ctx, run, notes, titles, menus };
}

const pick =
	(prefix: string): Picker =>
	(_title, options) =>
		options.find((o) => o.startsWith(prefix));

async function seed(entries: NewMemoryEntry[]): Promise<void> {
	const store = await openMemory({ path });
	try {
		const agent = store.forAgent();
		for (const entry of entries) agent.save(entry);
	} finally {
		store.close();
	}
}

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "mono-memory-cmd-"));
	path = join(dir, "memory.db");
	await __resetMemory(path);
});

afterEach(async () => {
	await __resetMemory();
	rmSync(dir, { recursive: true, force: true });
});

describe("/memory", () => {
	it("lists unexpired entries newest first with cleaned labels and described sources", async () => {
		const sessionId = "sess-secret-123";
		await seed([
			{ kind: "finding", text: " own\u001b[2J finding\u200b ", source: `pi:${sessionId}` },
			{ kind: "gotcha", text: "other pi entry", source: "pi:other-secret-456" },
			{ kind: "outcome", text: "external outcome", source: "cli\u001b[2J\u200b" },
		]);
		const { run, notes, titles, menus } = setup(sessionId);
		await run("", () => undefined);
		expect(titles).toEqual(["Memory: 3 entries"]);
		expect(menus[0]).toEqual([
			'#3 [outcome] external outcome (external "cli [2J")',
			"#2 [gotcha] other pi entry (another Pi session)",
			"#1 [finding] own [2J finding (this session)",
		]);
		expect(notes()).toEqual([]);
		const shown = [...titles, ...menus.flat()].join("\n");
		expect(shown).not.toMatch(/[\u0000-\u0008\u001b\u007f-\u009f\u200b]/);
		expect(shown).not.toContain(sessionId);
		expect(shown).not.toContain("other-secret-456");
		expect(shown).not.toContain("pi:");
	});

	it("titles a full page as the newest 30 entries", async () => {
		await seed(
			Array.from({ length: 32 }, (_, i) => ({
				kind: "finding" as const,
				text: `entry ${i}`,
				source: "pi:s",
			})),
		);
		const { run, titles, menus } = setup();
		await run("", () => undefined);
		expect(titles).toEqual(["Memory: newest 30 entries"]);
		expect(menus[0]).toHaveLength(30);
	});

	it("opens an entry detail with a text-free first line, metadata, and Back or cancel", async () => {
		const sessionId = "sess-secret-123";
		await seed([
			{
				kind: "finding",
				text: "own\u001b[2J finding\u200b",
				source: `pi:${sessionId}`,
				tags: ["tag\u0007one", "two"],
				workstream: "ws\u001b[31m",
			},
		]);
		const backRun = setup(sessionId);
		await backRun.run("", pick("#1"), pick(BACK_LABEL), () => undefined);
		const detail = backRun.titles[1];
		expect(detail.split("\n")[0]).toBe("Entry #1 · finding · from this session · 0m ago");
		expect(detail).toContain("own [2J finding");
		expect(detail).toContain("tags: tag one, two");
		expect(detail).toContain("workstream: ws [31m");
		expect(detail).toMatch(/expires: \d{4}-\d{2}-\d{2}T/);
		expect(backRun.menus[1]).toEqual([DELETE_LABEL, BACK_LABEL]);
		expect(backRun.titles).toHaveLength(3);
		expect(backRun.notes()).toEqual([]);

		const cancelRun = setup(sessionId);
		await cancelRun.run(
			"",
			pick("#1"),
			() => undefined,
			() => undefined,
		);
		expect(cancelRun.titles).toHaveLength(3);
		expect(cancelRun.titles[1]).toBe(detail);
		expect(cancelRun.notes()).toEqual([]);
	});

	it("cuts long text at 600 characters, offers the full text, and loops after showing it", async () => {
		const longText = `HEAD\u001b[2J ${"x".repeat(650)}\u200bTAIL-MARKER`;
		const cleaned = clean(longText);
		await seed([{ kind: "pointer", text: longText, source: "external:tag" }]);
		const { run, notes, titles, menus } = setup();
		await run("", pick("#1"), pick(FULL_TEXT_LABEL), pick(BACK_LABEL), () => undefined);
		expect(menus[1]).toEqual([FULL_TEXT_LABEL, DELETE_LABEL, BACK_LABEL]);
		expect(titles[1].split("\n")[2]).toBe(`${cleaned.slice(0, 599)}…`);
		expect(titles[1]).not.toContain("TAIL-MARKER");
		expect(notes()[0]).toEqual([`Entry #1: ${cleaned}`, "info"]);
		expect(titles).toHaveLength(4);
	});

	it("keeps an entry when Delete is cancelled and shows the detail again", async () => {
		await seed([{ kind: "outcome", text: "keep me", source: "external:tag" }]);
		const { run, ctx, notes, titles, menus } = setup();
		vi.mocked(ctx.ui.confirm).mockResolvedValue(false);
		await run("", pick("#1"), pick(DELETE_LABEL), pick(BACK_LABEL), () => undefined);
		expect(ctx.ui.confirm).toHaveBeenCalledWith(
			"Delete entry #1?",
			'This removes the entry saved by external "external:tag".\n\nkeep me',
		);
		expect(menus[2]).toEqual(menus[1]);
		expect(titles).toHaveLength(4);
		expect(notes()).toEqual([]);
		const check = await openMemory({ path });
		try {
			expect(check.forAgent().getEntry(1).text).toBe("keep me");
		} finally {
			check.close();
		}
	});

	it("deletes another source's entry after confirming and returns to the list", async () => {
		await seed([
			{ kind: "finding", text: "other source entry", source: "pi:other-secret-456" },
			{ kind: "gotcha", text: "remaining entry", source: "external:tag" },
		]);
		const { run, ctx, notes, titles, menus } = setup();
		await run("", pick("#1"), pick(DELETE_LABEL), () => undefined);
		expect(ctx.ui.confirm).toHaveBeenCalledWith(
			"Delete entry #1?",
			"This removes the entry saved by another Pi session.\n\nother source entry",
		);
		expect(notes()[0]).toEqual(["Deleted memory entry #1.", "info"]);
		expect(titles).toHaveLength(3);
		expect(menus[2]).toEqual(['#2 [gotcha] remaining entry (external "external:tag")']);
		const check = await openMemory({ path });
		try {
			expect(() => check.forAgent().getEntry(1)).toThrow();
			expect(check.forAgent().getEntry(2).text).toBe("remaining entry");
		} finally {
			check.close();
		}
	});

	it("warns and returns to the list when the chosen entry was removed", async () => {
		await seed([
			{ kind: "finding", text: "first", source: "pi:a" },
			{ kind: "gotcha", text: "second", source: "pi:b" },
		]);
		const { run, notes, titles, menus } = setup();
		await run(
			"",
			async (_title, options) => {
				const label = options.find((o) => o.startsWith("#2 "));
				if (!label) throw new Error("label not found");
				const other = await openMemory({ path });
				other.forUser().deleteEntry(2);
				other.close();
				return label;
			},
			() => undefined,
		);
		expect(notes()[0]?.[1]).toBe("warning");
		expect(String(notes()[0]?.[0])).toContain("Memory entry #2 is no longer available:");
		expect(titles).toHaveLength(2);
		expect(menus[1]).toEqual(["#1 [finding] first (another Pi session)"]);
	});

	it("warns and returns to the list when the chosen entry expired", async () => {
		await seed([
			{ kind: "finding", text: "first", source: "pi:a" },
			{ kind: "finding", text: "second", source: "pi:b" },
		]);
		const { run, notes, titles, menus } = setup();
		await run(
			"",
			async (_title, options) => {
				const label = options.find((o) => o.startsWith("#1 "));
				if (!label) throw new Error("label not found");
				const { DatabaseSync } = await import("node:sqlite");
				const raw = new DatabaseSync(path);
				raw.prepare("UPDATE entries SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", 1);
				raw.close();
				return label;
			},
			() => undefined,
		);
		expect(notes()[0]?.[1]).toBe("warning");
		expect(String(notes()[0]?.[0])).toContain("Memory entry #1 is no longer available:");
		expect(titles).toHaveLength(2);
		expect(menus[1]).toEqual(["#2 [finding] second (another Pi session)"]);
	});

	it("warns and returns to the list when the entry disappears before delete", async () => {
		await seed([{ kind: "finding", text: "gone", source: "external:tag" }]);
		const { run, ctx, notes, titles, menus } = setup();
		vi.mocked(ctx.ui.confirm).mockImplementation(async () => {
			const other = await openMemory({ path });
			other.forUser().deleteEntry(1);
			other.close();
			return true;
		});
		await run("", pick("#1"), pick(DELETE_LABEL), () => undefined);
		expect(notes()[0]?.[1]).toBe("warning");
		expect(String(notes()[0]?.[0])).toContain("Entry #1 was not deleted:");
		expect(notes()[1]).toEqual(["No memory entries.", "info"]);
		expect(titles).toHaveLength(2);
		expect(menus[1]).toEqual([DELETE_LABEL, BACK_LABEL]);
	});

	it("notifies and opens no dialog when the store is empty", async () => {
		const { run, ctx, notes } = setup();
		await run("");
		expect(ctx.ui.select).not.toHaveBeenCalled();
		expect(notes()).toEqual([["No memory entries.", "info"]]);
	});
});

describe("/memory clear", () => {
	it("clears every entry after confirming and reports the count", async () => {
		await seed([
			{ kind: "finding", text: "one", source: "pi:a" },
			{ kind: "gotcha", text: "two", source: "external:tag" },
		]);
		const { run, ctx, notes } = setup();
		await run("clear");
		expect(ctx.ui.confirm).toHaveBeenCalledWith(
			"Clear all memory entries?",
			"Delete every saved memory entry, including entries saved by other sessions.",
		);
		expect(notes()).toEqual([["Cleared 2 memory entries.", "info"]]);
		const check = await openMemory({ path });
		try {
			expect(check.forAgent().listEntries()).toEqual([]);
		} finally {
			check.close();
		}
	});

	it("leaves entries untouched when clear is cancelled", async () => {
		await seed([
			{ kind: "finding", text: "one", source: "pi:a" },
			{ kind: "gotcha", text: "two", source: "external:tag" },
		]);
		const { run, ctx, notes } = setup();
		vi.mocked(ctx.ui.confirm).mockResolvedValue(false);
		await run("clear");
		expect(notes()).toEqual([]);
		const check = await openMemory({ path });
		try {
			expect(check.forAgent().listEntries()).toHaveLength(2);
		} finally {
			check.close();
		}
	});

	it("reports when there is nothing to clear", async () => {
		const { run, notes } = setup();
		await run("clear");
		expect(notes()).toEqual([["No memory entries to clear.", "info"]]);
	});
});

describe("arguments, completions and errors", () => {
	it("reports bad arguments and completes clear", async () => {
		const { run, ctx, notes } = setup();
		await run("bogus");
		expect(notes()).toEqual([[USAGE, "warning"]]);
		await run("clear now");
		expect(notes()[1]).toEqual([USAGE, "warning"]);
		expect(ctx.ui.select).not.toHaveBeenCalled();
		const { command } = setup();
		expect(command.getArgumentCompletions?.("cl")).toEqual([expect.objectContaining({ value: "clear" })]);
		expect(command.getArgumentCompletions?.(" cl ")).toEqual([expect.objectContaining({ value: "clear" })]);
		expect(command.getArgumentCompletions?.("x")).toBeNull();
	});

	it("does nothing without a UI", async () => {
		const { command } = setup();
		const noUi = createMockCtx({ hasUI: false });
		await command.handler("", noUi as never);
		await command.handler("bogus", noUi as never);
		expect(noUi.ui.notify).not.toHaveBeenCalled();
	});

	it("notifies a cleaned error when the store cannot open", async () => {
		const blocker = join(dir, "blocker\u001b[2J\u200b");
		writeFileSync(blocker, "not a directory");
		await __resetMemory(join(blocker, "memory.db"));
		try {
			const { run, notes } = setup();
			await expect(run("")).resolves.toBeUndefined();
			expect(notes()).toHaveLength(1);
			expect(notes()[0][1]).toBe("error");
			expect(String(notes()[0][0])).toMatch(/^memory: /);
			expect(String(notes()[0][0])).not.toMatch(/[\u001b\u200b]/);
		} finally {
			await __resetMemory(path);
		}
	});
});

describe("cleaning", () => {
	it("cleans control and format characters in every title, label and notification", async () => {
		const text = `data\u001b[2J\u200b ${"x".repeat(650)}\u0007tail\u202e`;
		await seed([
			{
				kind: "finding",
				text,
				source: "cli\u001b[2J\u200b",
				tags: ["tag\u0007\u200b", "two"],
				workstream: "ws\u001b[31m\u200b",
			},
		]);
		const { run, ctx, notes, titles, menus } = setup("sess-secret-123");
		vi.mocked(ctx.ui.confirm).mockResolvedValue(false);
		await run("", pick("#1"), pick(FULL_TEXT_LABEL), pick(DELETE_LABEL), pick(BACK_LABEL), () => undefined);
		const shown = [
			...titles,
			...menus.flat(),
			...notes().map((note) => String(note[0])),
			...vi.mocked(ctx.ui.confirm).mock.calls.flat().map(String),
		].join("\n");
		expect(shown).not.toMatch(/[\u0000-\u0008\u001b\u007f-\u009f\u200b\u202e]/);
		expect(shown).not.toContain("sess-secret-123");
		expect(shown).not.toContain("pi:");
		expect(shown).not.toContain(DATA_NOTE);
	});
});
