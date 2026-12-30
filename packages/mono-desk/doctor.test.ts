import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DESK_SCHEMA_VERSION, openDesk } from "@hs1n/mono-desk-store";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_NAME } from "./command.js";
import { STALE_RULE } from "./doctor.js";
import extension from "./index.js";
import { __resetDesk } from "./watcher.js";

let dir: string;
let path: string;

function setup() {
	const { pi, captured } = createMockPi();
	extension(pi);
	const command = captured.commands.get(COMMAND_NAME);
	if (!command) throw new Error("not registered");
	const ctx = createMockCtx({ hasUI: true, sessionId: "me", cwd: dir });
	const run = async (args: string) => {
		await command.handler(args, ctx as never);
		return vi.mocked(ctx.ui.notify).mock.calls.map((c) => [c[0], c[1]]);
	};
	return { pi, run, command };
}

beforeEach(async () => {
	dir = mkdtempSync(join(homedir(), "mono-desk-doctor-"));
	path = join(dir, "data", "desk.db");
	await __resetDesk(path);
});

afterEach(async () => {
	vi.useRealTimers();
	await __resetDesk();
	rmSync(dir, { recursive: true, force: true });
});

describe("/desk doctor", () => {
	it("on a fresh desk: the path, the schema, no backups, the counts; nothing reaches the agent", async () => {
		const desk = await openDesk({ path });
		desk.close();
		const { pi, run } = setup();
		const notes = await run("doctor");
		expect(notes).toHaveLength(1);
		const [text, level] = notes[0];
		expect(level).toBe("info");
		expect(text).toContain(`File: ${path} (`);
		expect(text).toContain(
			`Schema: ${DESK_SCHEMA_VERSION} in the file, ${DESK_SCHEMA_VERSION} expected by this code: OK.`,
		);
		expect(text).toContain("Backups: none.");
		expect(text).toContain("Open: 0 decisions, 0 workstreams.");
		expect(text).toContain(`Sessions: 0 known, 0 stale (${STALE_RULE}).`);
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(pi.sendUserMessage).not.toHaveBeenCalled();
	});

	it("lists a backup with its age and marks a session that stopped reporting as stale", async () => {
		const old = new Date(Date.now() - 60 * 60 * 1000);
		const then = await openDesk({ path, now: () => old });
		then.registerSession({ id: "gone-session-id", role: "web", status: "idle" });
		then.close();
		const desk = await openDesk({ path });
		desk.registerSession({ id: "live-session-id", role: "api", status: "working" });
		desk.addDecision({ question: "Q?", source: "cli" });
		desk.upsertWorkstream("payments", { status: "active" });
		desk.close();
		const backup = `${path}.v${DESK_SCHEMA_VERSION - 1}.bak`;
		writeFileSync(backup, "copy");
		const twoDays = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
		utimesSync(backup, twoDays, twoDays);
		const before = readFileSync(path);
		const { run } = setup();
		const [[text]] = await run("doctor");
		expect(text).toContain(`- ${backup}: schema ${DESK_SCHEMA_VERSION - 1}, 4 B, 2d ago`);
		expect(text).toContain("Open: 1 decision, 1 workstream.");
		expect(text).toContain("Sessions: 2 known, 1 stale");
		expect(text).toMatch(/- api: working, last seen just now\n/);
		expect(text).toMatch(/- web: idle, last seen 1h ago \(stale\)$/);
		expect(text).not.toContain("session-id");
		// Read-only: the stale row is not pruned, the file is the same, and no backup is added.
		expect(readFileSync(path).equals(before)).toBe(true);
		expect(readdirSync(join(dir, "data")).filter((f) => f.endsWith(".bak"))).toEqual([
			`desk.db.v${DESK_SCHEMA_VERSION - 1}.bak`,
		]);
	});

	it("does not migrate an older file and does not make a missing one", async () => {
		const { run } = setup();
		const [[missing]] = await run("doctor");
		expect(missing).toContain(`No desk file at ${path} yet.`);
		expect(existsSync(join(dir, "data"))).toBe(false);

		const { DatabaseSync } = await import("node:sqlite");
		mkdirSync(join(dir, "data"));
		const raw = new DatabaseSync(path);
		raw.exec("PRAGMA user_version = 1");
		raw.close();
		const [, [older]] = await run("doctor");
		expect(older).toContain(
			`Schema: 1 in the file, ${DESK_SCHEMA_VERSION} expected by this code: the file is older.`,
		);
		expect(older).toContain(`Could not read all of the desk at ${path}: no such table`);
		expect(older).not.toContain("Open:");
		const again = new DatabaseSync(path);
		expect(Number((again.prepare("PRAGMA user_version").get() as { user_version: number }).user_version)).toBe(1);
		again.close();
		expect(readdirSync(join(dir, "data")).some((f) => f.endsWith(".bak"))).toBe(false);
	});

	it("says the file is newer than the code", async () => {
		const desk = await openDesk({ path });
		desk.close();
		const { DatabaseSync } = await import("node:sqlite");
		const raw = new DatabaseSync(path);
		raw.exec(`PRAGMA user_version = ${DESK_SCHEMA_VERSION + 1}`);
		raw.close();
		const { run } = setup();
		const [[text]] = await run("doctor");
		expect(text).toContain(
			`Schema: ${DESK_SCHEMA_VERSION + 1} in the file, ${DESK_SCHEMA_VERSION} expected by this code: the file is newer.`,
		);
	});

	it("says why a file cannot be opened, and where it is, and leaves it as it was", async () => {
		mkdirSync(join(dir, "data"));
		const junk = "this is not a SQLite file, only some text that is long enough";
		writeFileSync(path, junk);
		const { run } = setup();
		const [[text, level]] = await run("doctor");
		expect(level).toBe("info");
		expect(text).toContain(`File: ${path} (`);
		expect(text).toMatch(
			new RegExp(`Cannot read the desk at ${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: .*not a database`),
		);
		expect(readFileSync(path, "utf8")).toBe(junk);
	});
});
