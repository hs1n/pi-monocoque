import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	BUSY_TIMEOUT_MS,
	clean,
	DEFAULT_LIMIT,
	DEFAULT_TTL_MS,
	defaultMemoryPath,
	LIMITS,
	loadSqlite,
	MAX_ENTRIES,
	MAX_LIMIT,
	MAX_TTL_MS,
	MEMORY_DIR_NAME,
	MEMORY_FILE_NAME,
	MemoryError,
	type MemoryStore,
	openMemory,
	SQLITE_UNAVAILABLE,
} from "./index.js";

const BASE = Date.UTC(2026, 0, 1);
let dir: string;
let store: MemoryStore;
let clock: number;
const clockNow = () => new Date(BASE + clock);

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "memory-"));
	clock = 0;
	store = await openMemory({ path: join(dir, "sub", "memory.db"), now: clockNow });
});

afterEach(() => {
	store.close();
	rmSync(dir, { recursive: true, force: true });
});

async function seedEntries(path: string, count: number, expiresAt = "2099-01-01T00:00:00.000Z"): Promise<void> {
	const { DatabaseSync } = await import("node:sqlite");
	const raw = new DatabaseSync(path);
	raw.exec(`WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM seq WHERE x < ${count})
		INSERT INTO entries (kind, text, source, tags, workstream, created_at, expires_at)
		SELECT 'finding', 'seed ' || x, 'pi:seed', '[]', NULL, '2026-01-01T00:00:00.000Z', '${expiresAt}' FROM seq;`);
	raw.close();
}

describe("defaultMemoryPath", () => {
	it("uses an absolute XDG_DATA_HOME, else ~/.local/share", () => {
		expect(MEMORY_DIR_NAME).toBe("mono-memory");
		expect(MEMORY_FILE_NAME).toBe("memory.db");
		expect(defaultMemoryPath({ XDG_DATA_HOME: "/data" })).toBe("/data/mono-memory/memory.db");
		expect(defaultMemoryPath({ XDG_DATA_HOME: "relative" })).toMatch(/\.local\/share\/mono-memory\/memory\.db$/);
		expect(defaultMemoryPath({})).toMatch(/\.local\/share\/mono-memory\/memory\.db$/);
	});
});

describe("sqlite and text helpers", () => {
	it("names mono-memory-store when node:sqlite is unavailable, and loads it", async () => {
		expect(SQLITE_UNAVAILABLE).toContain("mono-memory-store");
		expect(SQLITE_UNAVAILABLE).not.toContain("mono-desk-store");
		const { DatabaseSync } = await loadSqlite();
		expect(typeof DatabaseSync).toBe("function");
	});

	it("clean removes controls, format characters and collapses whitespace", () => {
		expect(clean(" a\u001b[31mb\u200c c\n\t d ")).toBe("a [31mb c d");
		expect(clean("\u202eirrelevant\u0000")).toBe("irrelevant");
	});
});

describe("openMemory", () => {
	it("keeps the folder 0700 and the database and WAL files 0600, also repairing wider modes", async () => {
		const folder = join(dir, "sub");
		const path = store.path;
		expect(statSync(folder).mode & 0o777).toBe(0o700);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		store.save({ kind: "finding", text: "private", source: "pi:s" });
		for (const file of [path, `${path}-wal`, `${path}-shm`]) {
			if (existsSync(file)) expect(statSync(file).mode & 0o777).toBe(0o600);
		}
		store.close();
		chmodSync(folder, 0o755);
		chmodSync(path, 0o644);
		store = await openMemory({ path, now: clockNow });
		expect(statSync(folder).mode & 0o777).toBe(0o700);
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	it("uses WAL mode with a 5s busy timeout constant and opens an in-memory store", async () => {
		expect(BUSY_TIMEOUT_MS).toBe(5000);
		const { DatabaseSync } = await import("node:sqlite");
		const raw = new DatabaseSync(store.path);
		const row = raw.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
		raw.close();
		expect(row.journal_mode).toBe("wal");
		const memory = await openMemory({ path: ":memory:", now: clockNow });
		expect(memory.listEntries()).toEqual([]);
		memory.save({ kind: "gotcha", text: "trap", source: "pi:s" });
		expect(memory.getEntry(1).text).toBe("trap");
		memory.close();
		memory.close();
	});

	it("applies migration 1 with entries and its indexes, and refuses a newer schema", async () => {
		const { DatabaseSync } = await import("node:sqlite");
		const raw = new DatabaseSync(store.path);
		const version = raw.prepare("PRAGMA user_version").get() as { user_version: number };
		const indexes = (raw.prepare("PRAGMA index_list(entries)").all() as Array<{ name: string }>)
			.map((index) => index.name)
			.sort();
		raw.close();
		expect(version.user_version).toBe(1);
		expect(indexes).toEqual(["entries_expires", "entries_kind"]);

		const future = join(dir, "future.db");
		const rawFuture = new DatabaseSync(future);
		rawFuture.exec("PRAGMA user_version = 99");
		rawFuture.close();
		await expect(openMemory({ path: future, now: clockNow })).rejects.toThrow("newer than this code knows");
	});

	it("changes dataVersion when another connection commits", async () => {
		const other = await openMemory({ path: store.path, now: clockNow });
		const before = store.dataVersion();
		store.save({ kind: "finding", text: "mine", source: "pi:a" });
		expect(store.dataVersion()).toBe(before);
		other.save({ kind: "finding", text: "theirs", source: "pi:b" });
		expect(store.dataVersion()).not.toBe(before);
		other.close();
	});
});

describe("save", () => {
	it("saves trimmed text with default TTL and unique trimmed tags", () => {
		const entry = store.save({
			kind: "finding",
			text: "  where the API lives  ",
			source: " pi:s1 ",
			tags: [" api ", "api", "rapid"],
			workstream: " desk ",
		});
		expect(entry).toEqual({
			id: 1,
			kind: "finding",
			text: "where the API lives",
			source: "pi:s1",
			tags: ["api", "rapid"],
			workstream: "desk",
			createdAt: new Date(BASE).toISOString(),
			expiresAt: new Date(BASE + DEFAULT_TTL_MS).toISOString(),
		});
		expect(store.getEntry(entry.id)).toEqual(entry);
		const minimal = store.save({ kind: "pointer", text: "here", source: "pi:s1" });
		expect(minimal.tags).toEqual([]);
		expect("workstream" in minimal).toBe(false);
	});

	it("rejects empty or over-limit fields, bad kinds, tags and workstream", () => {
		const base = { kind: "finding" as const, text: "t", source: "pi:s" };
		expect(() => store.save({ ...base, text: " " })).toThrow("text is empty");
		expect(() => store.save({ ...base, text: "x".repeat(LIMITS.text + 1) })).toThrow(
			`text is longer than ${LIMITS.text} characters`,
		);
		expect(() => store.save({ ...base, source: " " })).toThrow("source is empty");
		expect(() => store.save({ ...base, source: "s".repeat(LIMITS.source + 1) })).toThrow("source is longer");
		expect(() => store.save({ ...base, kind: "intent" as never })).toThrow("unknown kind");
		expect(() => store.save({ ...base, tags: [" "] })).toThrow("a tag is empty");
		expect(() => store.save({ ...base, tags: ["t".repeat(LIMITS.tag + 1)] })).toThrow("a tag is longer");
		const tooMany = Array.from({ length: LIMITS.tags + 1 }, (_, i) => `tag${i}`);
		expect(() => store.save({ ...base, tags: tooMany })).toThrow(`more than ${LIMITS.tags} tags`);
		expect(() => store.save({ ...base, workstream: "w".repeat(LIMITS.workstream + 1) })).toThrow(
			"workstream is longer",
		);
		expect(store.listEntries()).toEqual([]);
	});

	it("computes expiresAt from the clock and accepts TTL override up to 7 days", () => {
		const overridden = store.save({ kind: "gotcha", text: "t", source: "pi:s", ttlMs: 60_000 });
		expect(overridden.expiresAt).toBe(new Date(BASE + 60_000).toISOString());
		const capped = store.save({ kind: "outcome", text: "t", source: "pi:s", ttlMs: MAX_TTL_MS });
		expect(capped.expiresAt).toBe(new Date(BASE + MAX_TTL_MS).toISOString());
	});

	it("rejects invalid ttlMs", () => {
		for (const ttlMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_TTL_MS + 1]) {
			expect(() => store.save({ kind: "finding", text: "t", source: "pi:s", ttlMs })).toThrow("ttlMs");
		}
	});
});

describe("expiry", () => {
	it("hides expired entries from get, list and search, and get throws MemoryError", () => {
		const short = store.save({
			kind: "finding",
			text: "short lived",
			source: "pi:s",
			tags: ["api"],
			ttlMs: 1000,
		});
		const long = store.save({ kind: "finding", text: "long lived", source: "pi:s", ttlMs: MAX_TTL_MS });
		clock += 1000;
		expect(store.getEntry(long.id).id).toBe(long.id);
		expect(() => store.getEntry(short.id)).toThrow(MemoryError);
		expect(store.listEntries().map((entry) => entry.id)).toEqual([long.id]);
		expect(store.searchEntries("lived").map((entry) => entry.id)).toEqual([long.id]);
		expect(store.prune()).toEqual({ expired: 1, trimmed: 0 });
		expect(store.prune()).toEqual({ expired: 0, trimmed: 0 });
	});
});

describe("listEntries", () => {
	it("lists newest first with default limit 30 and clamps to max 100", () => {
		for (let i = 0; i < 110; i++) {
			store.save({ kind: "finding", text: `entry ${i}`, source: "pi:s" });
		}
		const list = store.listEntries();
		expect(list).toHaveLength(DEFAULT_LIMIT);
		expect(list[0].text).toBe("entry 109");
		expect(list.at(-1)?.text).toBe("entry 80");
		expect(store.listEntries({ limit: 5 }).map((entry) => entry.text)).toEqual([
			"entry 109",
			"entry 108",
			"entry 107",
			"entry 106",
			"entry 105",
		]);
		expect(store.listEntries({ limit: 1000 })).toHaveLength(MAX_LIMIT);
		expect(store.searchEntries("entry")).toHaveLength(DEFAULT_LIMIT);
		expect(store.searchEntries("entry", { limit: 1000 })).toHaveLength(MAX_LIMIT);
		for (const limit of [0, -1, 1.5]) {
			expect(() => store.listEntries({ limit })).toThrow("limit must be");
			expect(() => store.searchEntries("entry", { limit })).toThrow("limit must be");
		}
	});

	it("filters by kind, workstream and exact case-insensitive tag", () => {
		const a = store.save({ kind: "finding", text: "a", source: "pi:s", workstream: "api", tags: ["api"] });
		const b = store.save({ kind: "gotcha", text: "b", source: "pi:s", workstream: "web", tags: ["rapid"] });
		const c = store.save({ kind: "finding", text: "c", source: "pi:s", workstream: "API", tags: ["API"] });
		expect(store.listEntries({ kind: "finding" }).map((entry) => entry.id)).toEqual([c.id, a.id]);
		expect(store.listEntries({ kind: "gotcha" }).map((entry) => entry.id)).toEqual([b.id]);
		expect(store.listEntries({ workstream: "api" }).map((entry) => entry.id)).toEqual([a.id]);
		expect(store.listEntries({ workstream: "API" }).map((entry) => entry.id)).toEqual([c.id]);
		expect(store.listEntries({ tag: "api" }).map((entry) => entry.id)).toEqual([c.id, a.id]);
		expect(store.listEntries({ tag: "rapid" }).map((entry) => entry.id)).toEqual([b.id]);
		expect(store.listEntries({ tag: "ap" }).map((entry) => entry.id)).toEqual([]);
		expect(() => store.listEntries({ kind: "intent" as never })).toThrow("unknown kind");
		expect(() => store.listEntries({ tag: "t".repeat(LIMITS.tag + 1) })).toThrow("tag is longer");
	});
});

describe("searchEntries", () => {
	it("matches text and tag values case-insensitively, including quotes and commas, not raw JSON", () => {
		const a = store.save({
			kind: "finding",
			text: 'He said "hello", then left',
			source: "pi:s",
			tags: ["needle"],
		});
		const b = store.save({ kind: "gotcha", text: "plain", source: "pi:s", tags: ['a,"b"'] });
		store.save({ kind: "outcome", text: "other", source: "pi:s", tags: ["rapid"] });
		expect(store.searchEntries('"hello",').map((entry) => entry.id)).toEqual([a.id]);
		expect(store.searchEntries("NEEDLE").map((entry) => entry.id)).toEqual([a.id]);
		expect(store.searchEntries('a,"B"').map((entry) => entry.id)).toEqual([b.id]);
		expect(store.searchEntries("[").map((entry) => entry.id)).toEqual([]);
		expect(store.searchEntries("plain", { kind: "finding" })).toEqual([]);
		expect(store.searchEntries("plain", { kind: "gotcha" }).map((entry) => entry.id)).toEqual([b.id]);
		expect(() => store.searchEntries("  ")).toThrow("query is empty");
	});
});

describe("forgetEntry and prune", () => {
	it("forgets only when source matches; refuses missing, expired and other writers", () => {
		const first = store.save({ kind: "finding", text: "mine", source: "pi:a" });
		const other = store.save({ kind: "finding", text: "theirs", source: "pi:b" });
		const expired = store.save({ kind: "finding", text: "old", source: "pi:a", ttlMs: 1000 });
		expect(() => store.forgetEntry(other.id, "pi:a")).toThrow(MemoryError);
		expect(() => store.forgetEntry(other.id, "pi:a")).toThrow("another source");
		expect(store.getEntry(other.id).id).toBe(other.id);
		store.forgetEntry(first.id, "pi:a");
		expect(() => store.getEntry(first.id)).toThrow(MemoryError);
		expect(() => store.forgetEntry(999, "pi:a")).toThrow("not found");
		clock += 1000;
		expect(() => store.forgetEntry(expired.id, "pi:a")).toThrow("expired");
		expect(store.listEntries().map((entry) => entry.id)).toEqual([other.id]);
	});

	it("trims the oldest entry when a save pushes the store above 1000", async () => {
		const path = join(dir, "cap.db");
		(await openMemory({ path, now: clockNow })).close();
		await seedEntries(path, MAX_ENTRIES - 1);
		const capped = await openMemory({ path, now: clockNow });
		try {
			const lastAtCap = capped.save({ kind: "finding", text: "id 1000", source: "pi:s", ttlMs: MAX_TTL_MS });
			expect(capped.prune()).toEqual({ expired: 0, trimmed: 0 });
			const overCap = capped.save({ kind: "finding", text: "id 1001", source: "pi:s", ttlMs: MAX_TTL_MS });
			expect(() => capped.getEntry(1)).toThrow(MemoryError);
			expect(capped.getEntry(2).text).toBe("seed 2");
			expect(capped.getEntry(lastAtCap.id).text).toBe("id 1000");
			expect(capped.getEntry(overCap.id).text).toBe("id 1001");
		} finally {
			capped.close();
		}
	});

	it("prunes an over-cap file on open", async () => {
		const path = join(dir, "overcap.db");
		(await openMemory({ path, now: clockNow })).close();
		await seedEntries(path, MAX_ENTRIES + 5);
		const reopened = await openMemory({ path, now: clockNow });
		try {
			expect(() => reopened.getEntry(1)).toThrow(MemoryError);
			expect(reopened.getEntry(6).text).toBe("seed 6");
			expect(reopened.getEntry(MAX_ENTRIES + 5).text).toBe(`seed ${MAX_ENTRIES + 5}`);
			expect(reopened.prune()).toEqual({ expired: 0, trimmed: 0 });
		} finally {
			reopened.close();
		}
	});
});

describe("deleteEntry and clear", () => {
	it("deletes another source's entry and an expired row, and refuses a missing id", () => {
		const mine = store.save({ kind: "finding", text: "mine", source: "pi:a" });
		const theirs = store.save({ kind: "gotcha", text: "theirs", source: "pi:b" });
		const expired = store.save({ kind: "outcome", text: "expired", source: "pi:c", ttlMs: 1000 });
		clock += 1000;
		store.deleteEntry(theirs.id);
		expect(store.listEntries().map((entry) => entry.id)).toEqual([mine.id]);
		store.deleteEntry(expired.id);
		expect(store.prune()).toEqual({ expired: 0, trimmed: 0 });
		expect(store.listEntries().map((entry) => entry.id)).toEqual([mine.id]);
		expect(() => store.deleteEntry(999)).toThrow(MemoryError);
		expect(() => store.deleteEntry(999)).toThrow("memory entry #999 not found");
	});

	it("clear returns the count, removes every entry and returns 0 when empty", () => {
		expect(store.clear()).toBe(0);
		store.save({ kind: "finding", text: "one", source: "pi:a" });
		store.save({ kind: "gotcha", text: "two", source: "external:tag" });
		expect(store.clear()).toBe(2);
		expect(store.listEntries()).toEqual([]);
		expect(store.clear()).toBe(0);
		expect(() => store.getEntry(1)).toThrow(MemoryError);
	});

	it("leaves no deleted text in the database or WAL files after deleteEntry", async () => {
		const path = join(dir, "delete-secret.db");
		const secret = await openMemory({ path, now: clockNow });
		const removed = secret.save({ kind: "finding", text: "TOPSECRET-DELETE-TEXT", source: "external:other" });
		secret.save({ kind: "finding", text: "KEPT-TEXT", source: "pi:keep" });
		secret.deleteEntry(removed.id);
		const bytes = [path, `${path}-wal`]
			.filter(existsSync)
			.map((file) => readFileSync(file).toString("latin1"))
			.join("");
		secret.close();
		expect(bytes).not.toContain("TOPSECRET-DELETE-TEXT");
	});

	it("leaves no deleted text in the database or WAL files after clear", async () => {
		const path = join(dir, "clear-secret.db");
		const secret = await openMemory({ path, now: clockNow });
		secret.save({ kind: "finding", text: "TOPSECRET-CLEAR-ONE", source: "pi:a" });
		secret.save({ kind: "gotcha", text: "TOPSECRET-CLEAR-TWO", source: "external:tag" });
		expect(secret.clear()).toBe(2);
		const bytes = [path, `${path}-wal`]
			.filter(existsSync)
			.map((file) => readFileSync(file).toString("latin1"))
			.join("");
		secret.close();
		expect(bytes).not.toContain("TOPSECRET-CLEAR");
	});
});

describe("deleted text", () => {
	it("overwrites deleted text in the database and WAL files", async () => {
		const path = join(dir, "secret.db");
		const secret = await openMemory({ path, now: clockNow });
		const expired = secret.save({
			kind: "finding",
			text: "TOPSECRET-EXPIRED-TEXT",
			source: "pi:s",
			ttlMs: 1000,
		});
		const forgotten = secret.save({ kind: "gotcha", text: "TOPSECRET-FORGOTTEN-TEXT", source: "pi:s" });
		secret.forgetEntry(forgotten.id, "pi:s");
		clock += 1000;
		secret.prune();
		expect(expired.id).toBeGreaterThan(0);
		const bytes = [path, `${path}-wal`]
			.filter(existsSync)
			.map((file) => readFileSync(file).toString("latin1"))
			.join("");
		secret.close();
		expect(bytes).not.toContain("TOPSECRET");
	});
});

describe("plain Node import", () => {
	it("imports store.ts directly and lets several processes write at once", async () => {
		const { execFile } = await import("node:child_process");
		const { promisify } = await import("node:util");
		const script = `
			import { registerHooks } from "node:module";
			registerHooks({ resolve(s, c, next) {
				try { return next(s, c); } catch (e) { if (s.startsWith("./") && s.endsWith(".js")) return next(s.slice(0, -3) + ".ts", c); throw e; }
			} });
			const { openMemory } = await import(${JSON.stringify(join(import.meta.dirname, "store.ts"))});
			const store = await openMemory({ path: process.argv[1] });
			store.save({ kind: "finding", text: process.argv[2], source: "node:" + process.argv[2] });
			store.close();`;
		for (let round = 0; round < 2; round++) {
			const path = join(dir, `race-${round}`, "memory.db");
			const runs = Array.from({ length: 4 }, (_, i) =>
				promisify(execFile)(process.execPath, [
					"--no-warnings",
					"--input-type=module",
					"-e",
					script,
					path,
					`w${i}`,
				]),
			);
			const results = await Promise.allSettled(runs);
			expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
			const check = await openMemory({ path, now: clockNow });
			expect(
				check
					.listEntries()
					.map((entry) => entry.text)
					.sort(),
			).toEqual(["w0", "w1", "w2", "w3"]);
			check.close();
		}
	}, 30_000);
});
