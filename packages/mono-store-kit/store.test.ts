import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	BUSY_TIMEOUT_MS,
	createTextValidators,
	defaultStorePath,
	loadSqlite,
	openStore,
	rowText,
	type StoreConnection,
	sqliteUnavailableMessage,
} from "./index.js";

class StoreError extends Error {
	override name = "StoreError";
}

const fail = (message: string) => new StoreError(message);

const MIGRATIONS = [
	`CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);`,
	`ALTER TABLE items ADD COLUMN note TEXT;`,
] as const;

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "store-kit-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

async function openTest(
	path: string,
	extra: { journalRetry?: boolean; now?: () => Date } = {},
): Promise<StoreConnection> {
	return openStore({
		path,
		migrations: MIGRATIONS,
		packageName: "mono-test-store",
		error: fail,
		subject: "widget",
		...extra,
	});
}

describe("defaultStorePath", () => {
	it("uses an absolute XDG_DATA_HOME, else ~/.local/share", () => {
		expect(defaultStorePath({ dirName: "mono-desk", fileName: "desk.db", env: { XDG_DATA_HOME: "/data" } })).toBe(
			"/data/mono-desk/desk.db",
		);
		expect(
			defaultStorePath({ dirName: "mono-desk", fileName: "desk.db", env: { XDG_DATA_HOME: "relative" } }),
		).toMatch(/\.local\/share\/mono-desk\/desk\.db$/);
		expect(defaultStorePath({ dirName: "mono-desk", fileName: "desk.db", env: {} })).toMatch(
			/\.local\/share\/mono-desk\/desk\.db$/,
		);
		expect(defaultStorePath({ dirName: "x", fileName: "y.db", env: { XDG_DATA_HOME: " /data " } })).toBe(
			"/data/x/y.db",
		);
	});
});

describe("openStore errors", () => {
	it("names the store and its file when the file is not a database", async () => {
		const path = join(dir, "widget.db");
		writeFileSync(path, "not a database, just text that is long enough to fill a header page".repeat(20));
		const error = await openTest(path).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(StoreError);
		expect((error as Error).message).toContain(`cannot open the widget database ${path}:`);
		expect((error as Error).cause).toBeInstanceOf(Error);
	});
});

describe("sqlite helpers", () => {
	it("names the consumer package when node:sqlite is unavailable, and loads it", async () => {
		const message = sqliteUnavailableMessage("mono-test-store");
		expect(message).toContain("mono-test-store");
		expect(message).not.toContain("mono-desk-store");
		const { DatabaseSync } = await loadSqlite("mono-test-store");
		expect(typeof DatabaseSync).toBe("function");
	});
});

describe("validation helpers", () => {
	it("trims required and optional text, caps length, and throws the consumer error", () => {
		const { withinLimit, required, optional } = createTextValidators(fail);
		expect(withinLimit("abc", "field", 3)).toBe("abc");
		expect(() => withinLimit("abcd", "field", 3)).toThrow(StoreError);
		expect(() => withinLimit("abcd", "field", 3)).toThrow("field is longer than 3 characters");
		expect(required("  value  ", "field", 10)).toBe("value");
		expect(() => required(" ", "field", 10)).toThrow(StoreError);
		expect(() => required(" ", "field", 10)).toThrow("field is empty");
		expect(optional("  value  ", "field", 10)).toBe("value");
		expect(optional(" ", "field", 10)).toBeNull();
		expect(optional(undefined, "field", 10)).toBeNull();
	});

	it("extracts only string row values", () => {
		expect(rowText("a")).toBe("a");
		expect(rowText(1)).toBeUndefined();
		expect(rowText(null)).toBeUndefined();
		expect(rowText(new Uint8Array())).toBeUndefined();
	});
});

describe("openStore", () => {
	// Changing a file's owner needs root; elsewhere the check is reasoned, not run.
	it.runIf(process.getuid?.() === 0)("refuses a database or a writable folder another user owns", async () => {
		const shared = join(dir, "shared");
		mkdirSync(shared);
		chownSync(shared, 4321, 4321);
		chmodSync(shared, 0o777);
		await expect(openTest(join(shared, "widget.db"))).rejects.toThrow(/belongs to another user and others can write/);
		chmodSync(shared, 0o1777);
		const sticky = await openTest(join(shared, "ok.db"));
		sticky.close();
		const theirs = join(dir, "theirs.db");
		writeFileSync(theirs, "");
		chownSync(theirs, 4321, 4321);
		await expect(openTest(theirs)).rejects.toThrow(/belongs to another user/);
	});

	it("leaves the mode of a folder that holds other files alone", async () => {
		const project = join(dir, "project");
		mkdirSync(project, { mode: 0o755 });
		chmodSync(project, 0o755);
		writeFileSync(join(project, "README.md"), "mine");
		const path = join(project, "widget.db");
		const connection = await openTest(path);
		expect(statSync(project).mode & 0o777).toBe(0o755);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		connection.close();
	});

	it("keeps the folder and database private, and repairs wider modes on reopen", async () => {
		const path = join(dir, "sub", "widget.db");
		let connection = await openTest(path);
		expect(statSync(join(dir, "sub")).mode & 0o777).toBe(0o700);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		connection.close();
		chmodSync(join(dir, "sub"), 0o755);
		chmodSync(path, 0o644);
		connection = await openTest(path);
		expect(statSync(join(dir, "sub")).mode & 0o777).toBe(0o700);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		for (const file of [path, `${path}-wal`, `${path}-shm`]) {
			if (existsSync(file)) expect(statSync(file).mode & 0o777).toBe(0o600);
		}
		connection.close();
	});

	it("sets WAL, the busy timeout and secure_delete on a file store", async () => {
		const path = join(dir, "sub", "pragmas.db");
		const connection = await openTest(path);
		const journal = connection.db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
		const timeout = connection.db.prepare("PRAGMA busy_timeout").get() as { timeout: number };
		const secureDelete = connection.db.prepare("PRAGMA secure_delete").get() as { secure_delete: number };
		expect(BUSY_TIMEOUT_MS).toBe(5000);
		expect(journal.journal_mode).toBe("wal");
		expect(timeout.timeout).toBe(BUSY_TIMEOUT_MS);
		expect(secureDelete.secure_delete).toBe(1);
		connection.close();
	});

	it("applies migrations in order, keeps data, and refuses a newer schema with the consumer error", async () => {
		const path = join(dir, "migrate.db");
		const first = await openTest(path);
		const version = first.db.prepare("PRAGMA user_version").get() as { user_version: number };
		expect(version.user_version).toBe(MIGRATIONS.length);
		first.db.prepare("INSERT INTO items (name, note) VALUES (?, ?)").run("kept", "note");
		first.close();

		const second = await openTest(path);
		const row = second.db.prepare("SELECT name, note FROM items").get() as { name: string; note: string };
		expect(row).toEqual({ name: "kept", note: "note" });
		second.close();

		const future = join(dir, "future.db");
		const { DatabaseSync } = await loadSqlite("mono-test-store");
		const raw = new DatabaseSync(future);
		raw.exec("PRAGMA user_version = 99");
		raw.close();
		await expect(openTest(future)).rejects.toThrow(StoreError);
		await expect(openTest(future)).rejects.toThrow(
			"the widget database is schema 99, newer than this code knows (2); update the extension and reload Pi (/reload)",
		);
	});

	it("opens an in-memory store, uses the injected clock, and closes idempotently", async () => {
		const fixed = new Date("2026-01-02T03:04:05.000Z");
		const connection = await openTest(":memory:", { now: () => fixed });
		expect(connection.now()).toBe(fixed);
		connection.db.prepare("INSERT INTO items (name, note) VALUES (?, ?)").run("a", "b");
		const count = connection.db.prepare("SELECT COUNT(*) AS count FROM items").get() as { count: number };
		expect(Number(count.count)).toBe(1);
		connection.checkpoint();
		connection.close();
		connection.close();
	});

	it("reports dataVersion changes from another connection", async () => {
		const path = join(dir, "version.db");
		const first = await openTest(path);
		const second = await openTest(path);
		const before = first.dataVersion();
		first.db.prepare("INSERT INTO items (name) VALUES (?)").run("mine");
		expect(first.dataVersion()).toBe(before);
		second.db.prepare("INSERT INTO items (name) VALUES (?)").run("theirs");
		expect(first.dataVersion()).not.toBe(before);
		first.close();
		second.close();
	});

	it("accepts the WAL retry option", async () => {
		const path = join(dir, "retry.db");
		const connection = await openTest(path, { journalRetry: true });
		const journal = connection.db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
		expect(journal.journal_mode).toBe("wal");
		connection.close();
	});
});
