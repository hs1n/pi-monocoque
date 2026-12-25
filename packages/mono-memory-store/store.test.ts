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
	type MemoryAgentStore,
	MemoryError,
	type MemoryStore,
	type MemoryUserStore,
	openMemory,
	SQLITE_UNAVAILABLE,
} from "./index.js";

const BASE = Date.UTC(2026, 0, 1);
let dir: string;
let store: MemoryStore;
let agent: MemoryAgentStore;
let user: MemoryUserStore;
let clock: number;
const clockNow = () => new Date(BASE + clock);

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "memory-"));
	clock = 0;
	store = await openMemory({ path: join(dir, "sub", "memory.db"), now: clockNow });
	agent = store.forAgent();
	user = store.forUser();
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
		agent.save({ kind: "finding", text: "private", source: "pi:s" });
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
		const memoryAgent = memory.forAgent();
		expect(memoryAgent.listEntries()).toEqual([]);
		memoryAgent.save({ kind: "gotcha", text: "trap", source: "pi:s" });
		expect(memoryAgent.getEntry(1).text).toBe("trap");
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
		agent.save({ kind: "finding", text: "mine", source: "pi:a" });
		expect(store.dataVersion()).toBe(before);
		other.forAgent().save({ kind: "finding", text: "theirs", source: "pi:b" });
		expect(store.dataVersion()).not.toBe(before);
		other.close();
	});
});

describe("save", () => {
	it("saves trimmed text with default TTL and unique trimmed tags", () => {
		const entry = agent.save({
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
		expect(agent.getEntry(entry.id)).toEqual(entry);
		const minimal = agent.save({ kind: "pointer", text: "here", source: "pi:s1" });
		expect(minimal.tags).toEqual([]);
		expect("workstream" in minimal).toBe(false);
	});

	it("rejects empty or over-limit fields, bad kinds, tags and workstream", () => {
		const base = { kind: "finding" as const, text: "t", source: "pi:s" };
		expect(() => agent.save({ ...base, text: " " })).toThrow("text is empty");
		expect(() => agent.save({ ...base, text: "x".repeat(LIMITS.text + 1) })).toThrow(
			`text is longer than ${LIMITS.text} characters`,
		);
		expect(() => agent.save({ ...base, source: " " })).toThrow("source is empty");
		expect(() => agent.save({ ...base, source: "s".repeat(LIMITS.source + 1) })).toThrow("source is longer");
		expect(() => agent.save({ ...base, kind: "intent" as never })).toThrow("unknown kind");
		expect(() => agent.save({ ...base, tags: [" "] })).toThrow("a tag is empty");
		expect(() => agent.save({ ...base, tags: ["t".repeat(LIMITS.tag + 1)] })).toThrow("a tag is longer");
		const tooMany = Array.from({ length: LIMITS.tags + 1 }, (_, i) => `tag${i}`);
		expect(() => agent.save({ ...base, tags: tooMany })).toThrow(`more than ${LIMITS.tags} tags`);
		// A huge list fails at the cap, not after quadratic work over all of it.
		const huge = Array.from({ length: 100_000 }, (_, i) => `t${i}`);
		const started = performance.now();
		expect(() => agent.save({ ...base, tags: huge })).toThrow(`more than ${LIMITS.tags} tags`);
		expect(performance.now() - started).toBeLessThan(100);
		expect(() => agent.save({ ...base, workstream: "w".repeat(LIMITS.workstream + 1) })).toThrow(
			"workstream is longer",
		);
		expect(agent.listEntries()).toEqual([]);
	});

	it("computes expiresAt from the clock and accepts TTL override up to 7 days", () => {
		const overridden = agent.save({ kind: "gotcha", text: "t", source: "pi:s", ttlMs: 60_000 });
		expect(overridden.expiresAt).toBe(new Date(BASE + 60_000).toISOString());
		const capped = agent.save({ kind: "outcome", text: "t", source: "pi:s", ttlMs: MAX_TTL_MS });
		expect(capped.expiresAt).toBe(new Date(BASE + MAX_TTL_MS).toISOString());
	});

	it("rejects invalid ttlMs", () => {
		for (const ttlMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_TTL_MS + 1]) {
			expect(() => agent.save({ kind: "finding", text: "t", source: "pi:s", ttlMs })).toThrow("ttlMs");
		}
	});
});

describe("expiry", () => {
	it("hides expired entries from get, list and search, and get throws MemoryError", () => {
		const short = agent.save({
			kind: "finding",
			text: "short lived",
			source: "pi:s",
			tags: ["api"],
			ttlMs: 1000,
		});
		const long = agent.save({ kind: "finding", text: "long lived", source: "pi:s", ttlMs: MAX_TTL_MS });
		clock += 1000;
		expect(agent.getEntry(long.id).id).toBe(long.id);
		expect(() => agent.getEntry(short.id)).toThrow(MemoryError);
		expect(agent.listEntries().map((entry) => entry.id)).toEqual([long.id]);
		expect(agent.searchEntries("lived").map((entry) => entry.id)).toEqual([long.id]);
		expect(store.prune()).toEqual({ expired: 1, trimmed: 0 });
		expect(store.prune()).toEqual({ expired: 0, trimmed: 0 });
	});
});

describe("listEntries", () => {
	it("lists newest first with default limit 30 and clamps to max 100", () => {
		for (let i = 0; i < 110; i++) {
			agent.save({ kind: "finding", text: `entry ${i}`, source: "pi:s" });
		}
		const list = agent.listEntries();
		expect(list).toHaveLength(DEFAULT_LIMIT);
		expect(list[0].text).toBe("entry 109");
		expect(list.at(-1)?.text).toBe("entry 80");
		expect(agent.listEntries({ limit: 5 }).map((entry) => entry.text)).toEqual([
			"entry 109",
			"entry 108",
			"entry 107",
			"entry 106",
			"entry 105",
		]);
		expect(agent.listEntries({ limit: 1000 })).toHaveLength(MAX_LIMIT);
		expect(agent.searchEntries("entry")).toHaveLength(DEFAULT_LIMIT);
		expect(agent.searchEntries("entry", { limit: 1000 })).toHaveLength(MAX_LIMIT);
		for (const limit of [0, -1, 1.5]) {
			expect(() => agent.listEntries({ limit })).toThrow("limit must be");
			expect(() => agent.searchEntries("entry", { limit })).toThrow("limit must be");
		}
	});

	it("filters by kind, workstream and exact case-insensitive tag", () => {
		const a = agent.save({ kind: "finding", text: "a", source: "pi:s", workstream: "api", tags: ["api"] });
		const b = agent.save({ kind: "gotcha", text: "b", source: "pi:s", workstream: "web", tags: ["rapid"] });
		const c = agent.save({ kind: "finding", text: "c", source: "pi:s", workstream: "API", tags: ["API"] });
		expect(agent.listEntries({ kind: "finding" }).map((entry) => entry.id)).toEqual([c.id, a.id]);
		expect(agent.listEntries({ kind: "gotcha" }).map((entry) => entry.id)).toEqual([b.id]);
		expect(agent.listEntries({ workstream: "api" }).map((entry) => entry.id)).toEqual([a.id]);
		expect(agent.listEntries({ workstream: "API" }).map((entry) => entry.id)).toEqual([c.id]);
		expect(agent.listEntries({ tag: "api" }).map((entry) => entry.id)).toEqual([c.id, a.id]);
		expect(agent.listEntries({ tag: "rapid" }).map((entry) => entry.id)).toEqual([b.id]);
		expect(agent.listEntries({ tag: "ap" }).map((entry) => entry.id)).toEqual([]);
		expect(() => agent.listEntries({ kind: "intent" as never })).toThrow("unknown kind");
		expect(() => agent.listEntries({ tag: "t".repeat(LIMITS.tag + 1) })).toThrow("tag is longer");
	});
});

describe("searchEntries", () => {
	it("matches text and tag values case-insensitively, including quotes and commas, not raw JSON", () => {
		const a = agent.save({
			kind: "finding",
			text: 'He said "hello", then left',
			source: "pi:s",
			tags: ["needle"],
		});
		const b = agent.save({ kind: "gotcha", text: "plain", source: "pi:s", tags: ['a,"b"'] });
		agent.save({ kind: "outcome", text: "other", source: "pi:s", tags: ["rapid"] });
		expect(agent.searchEntries('"hello",').map((entry) => entry.id)).toEqual([a.id]);
		expect(agent.searchEntries("NEEDLE").map((entry) => entry.id)).toEqual([a.id]);
		expect(agent.searchEntries('a,"B"').map((entry) => entry.id)).toEqual([b.id]);
		expect(agent.searchEntries("[").map((entry) => entry.id)).toEqual([]);
		expect(agent.searchEntries("plain", { kind: "finding" })).toEqual([]);
		expect(agent.searchEntries("plain", { kind: "gotcha" }).map((entry) => entry.id)).toEqual([b.id]);
		expect(() => agent.searchEntries("  ")).toThrow("query is empty");
	});

	it("still searches when another writer left a row with tags that are not JSON", async () => {
		const alpha = agent.save({ kind: "finding", text: "alpha", source: "pi:s", tags: ["t"] });
		const beta = agent.save({ kind: "finding", text: "beta", source: "pi:s", tags: ["t"] });
		const { DatabaseSync } = await import("node:sqlite");
		const raw = new DatabaseSync(store.path);
		raw.prepare("UPDATE entries SET tags = 'not json' WHERE id = ?").run(beta.id);
		raw.close();
		expect(agent.searchEntries("alpha").map((entry) => entry.id)).toEqual([alpha.id]);
		expect(agent.listEntries({ tag: "t" }).map((entry) => entry.id)).toEqual([alpha.id]);
	});
});

describe("forgetEntry and prune", () => {
	it("forgets only when source matches; refuses missing, expired and other writers", () => {
		const first = agent.save({ kind: "finding", text: "mine", source: "pi:a" });
		const other = agent.save({ kind: "finding", text: "theirs", source: "pi:b" });
		const expired = agent.save({ kind: "finding", text: "old", source: "pi:a", ttlMs: 1000 });
		expect(() => agent.forgetEntry(other.id, "pi:a")).toThrow(MemoryError);
		expect(() => agent.forgetEntry(other.id, "pi:a")).toThrow("another source");
		expect(agent.getEntry(other.id).id).toBe(other.id);
		agent.forgetEntry(first.id, "pi:a");
		expect(() => agent.getEntry(first.id)).toThrow(MemoryError);
		expect(() => agent.forgetEntry(999, "pi:a")).toThrow("not found");
		clock += 1000;
		expect(() => agent.forgetEntry(expired.id, "pi:a")).toThrow("expired");
		expect(agent.listEntries().map((entry) => entry.id)).toEqual([other.id]);
	});

	it("trims the oldest entry when a save pushes the store above 1000", async () => {
		const path = join(dir, "cap.db");
		(await openMemory({ path, now: clockNow })).close();
		await seedEntries(path, MAX_ENTRIES - 1);
		const capped = await openMemory({ path, now: clockNow });
		const cappedAgent = capped.forAgent();
		try {
			const lastAtCap = cappedAgent.save({ kind: "finding", text: "id 1000", source: "pi:s", ttlMs: MAX_TTL_MS });
			expect(capped.prune()).toEqual({ expired: 0, trimmed: 0 });
			const overCap = cappedAgent.save({ kind: "finding", text: "id 1001", source: "pi:s", ttlMs: MAX_TTL_MS });
			expect(() => cappedAgent.getEntry(1)).toThrow(MemoryError);
			expect(cappedAgent.getEntry(2).text).toBe("seed 2");
			expect(cappedAgent.getEntry(lastAtCap.id).text).toBe("id 1000");
			expect(cappedAgent.getEntry(overCap.id).text).toBe("id 1001");
		} finally {
			capped.close();
		}
	});

	it("prunes an over-cap file on open", async () => {
		const path = join(dir, "overcap.db");
		(await openMemory({ path, now: clockNow })).close();
		await seedEntries(path, MAX_ENTRIES + 5);
		const reopened = await openMemory({ path, now: clockNow });
		const reopenedAgent = reopened.forAgent();
		try {
			expect(() => reopenedAgent.getEntry(1)).toThrow(MemoryError);
			expect(reopenedAgent.getEntry(6).text).toBe("seed 6");
			expect(reopenedAgent.getEntry(MAX_ENTRIES + 5).text).toBe(`seed ${MAX_ENTRIES + 5}`);
			expect(reopened.prune()).toEqual({ expired: 0, trimmed: 0 });
		} finally {
			reopened.close();
		}
	});
});

describe("capability surfaces", () => {
	it("gives the agent surface no unrestricted delete and the user surface delete and clear", () => {
		const agentSurface = store.forAgent();
		const userSurface = store.forUser();
		expect(Object.keys(agentSurface).sort()).toEqual([
			"forgetEntry",
			"getEntry",
			"listEntries",
			"save",
			"searchEntries",
		]);
		expect("deleteEntry" in agentSurface).toBe(false);
		expect("clear" in agentSurface).toBe(false);
		expect(Object.keys(userSurface).sort()).toEqual(["clear", "deleteEntry", "getEntry", "listEntries", "now"]);
		expect("forgetEntry" in userSurface).toBe(false);
		const entry = agentSurface.save({ kind: "finding", text: "mine", source: "pi:a" });
		expect(userSurface.getEntry(entry.id).id).toBe(entry.id);
		userSurface.deleteEntry(entry.id);
		expect(agentSurface.listEntries()).toEqual([]);
	});
});

describe("deleteEntry and clear", () => {
	it("deletes another source's entry and an expired row, and refuses a missing id", () => {
		const mine = agent.save({ kind: "finding", text: "mine", source: "pi:a" });
		const theirs = agent.save({ kind: "gotcha", text: "theirs", source: "pi:b" });
		const expired = agent.save({ kind: "outcome", text: "expired", source: "pi:c", ttlMs: 1000 });
		clock += 1000;
		user.deleteEntry(theirs.id);
		expect(agent.listEntries().map((entry) => entry.id)).toEqual([mine.id]);
		user.deleteEntry(expired.id);
		expect(store.prune()).toEqual({ expired: 0, trimmed: 0 });
		expect(agent.listEntries().map((entry) => entry.id)).toEqual([mine.id]);
		expect(() => user.deleteEntry(999)).toThrow(MemoryError);
		expect(() => user.deleteEntry(999)).toThrow("memory entry #999 not found");
	});

	it("clear returns the count, removes every entry and returns 0 when empty", () => {
		expect(user.clear()).toBe(0);
		agent.save({ kind: "finding", text: "one", source: "pi:a" });
		agent.save({ kind: "gotcha", text: "two", source: "external:tag" });
		expect(user.clear()).toBe(2);
		expect(agent.listEntries()).toEqual([]);
		expect(user.clear()).toBe(0);
		expect(() => agent.getEntry(1)).toThrow(MemoryError);
	});

	it("leaves no deleted text in the database or WAL files after deleteEntry", async () => {
		const path = join(dir, "delete-secret.db");
		const secret = await openMemory({ path, now: clockNow });
		const secretAgent = secret.forAgent();
		const secretUser = secret.forUser();
		const removed = secretAgent.save({
			kind: "finding",
			text: "TOPSECRET-DELETE-TEXT",
			source: "external:other",
		});
		secretAgent.save({ kind: "finding", text: "KEPT-TEXT", source: "pi:keep" });
		secretUser.deleteEntry(removed.id);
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
		const secretAgent = secret.forAgent();
		const secretUser = secret.forUser();
		secretAgent.save({ kind: "finding", text: "TOPSECRET-CLEAR-ONE", source: "pi:a" });
		secretAgent.save({ kind: "gotcha", text: "TOPSECRET-CLEAR-TWO", source: "external:tag" });
		expect(secretUser.clear()).toBe(2);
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
		const secretAgent = secret.forAgent();
		const expired = secretAgent.save({
			kind: "finding",
			text: "TOPSECRET-EXPIRED-TEXT",
			source: "pi:s",
			ttlMs: 1000,
		});
		const forgotten = secretAgent.save({ kind: "gotcha", text: "TOPSECRET-FORGOTTEN-TEXT", source: "pi:s" });
		secretAgent.forgetEntry(forgotten.id, "pi:s");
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
			store.forAgent().save({ kind: "finding", text: process.argv[2], source: "node:" + process.argv[2] });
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
					.forAgent()
					.listEntries()
					.map((entry) => entry.text)
					.sort(),
			).toEqual(["w0", "w1", "w2", "w3"]);
			check.close();
		}
	}, 30_000);
});
