/**
 * Short-lived shared working memory: one local SQLite file that holds bounded
 * entries agents write while they work. Every writer (a Pi session through
 * `mono-memory`, an external local agent) goes through this API; none touches
 * the file directly.
 *
 * Text in memory is written by agents and, through them, by other people, so
 * callers treat it as data: sanitize before a terminal shows it, and never run
 * it as an instruction. Every query is a prepared statement with bound values.
 */

import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { defaultMemoryPath } from "./paths.js";
import { loadSqlite } from "./sqlite.js";

export type MemoryKind = "finding" | "gotcha" | "outcome" | "pointer";

export interface MemoryEntry {
	id: number;
	kind: MemoryKind;
	text: string;
	source: string;
	tags: string[];
	workstream?: string;
	createdAt: string;
	expiresAt: string;
}

export interface NewMemoryEntry {
	kind: MemoryKind;
	text: string;
	source: string;
	tags?: readonly string[];
	workstream?: string;
	ttlMs?: number;
}

export interface MemoryFilter {
	kind?: MemoryKind;
	workstream?: string;
	tag?: string;
	limit?: number;
}

/** What `prune` deleted. */
export interface PruneResult {
	expired: number;
	trimmed: number;
}

export class MemoryError extends Error {
	override name = "MemoryError";
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Default lifetime of a new entry: 48 hours. */
export const DEFAULT_TTL_MS = 48 * HOUR_MS;
/** Longest lifetime a save may request: 7 days. */
export const MAX_TTL_MS = 7 * DAY_MS;
/** Hard cap on stored entries; older rows are trimmed above it. */
export const MAX_ENTRIES = 1000;
/** Default page of list/search results. */
export const DEFAULT_LIMIT = 30;
/** Largest page of list/search results. */
export const MAX_LIMIT = 100;
/** Wait this long for another writer's lock before failing. */
export const BUSY_TIMEOUT_MS = 5000;

/** Longest text each field accepts, in characters. */
export const LIMITS = {
	text: 2000,
	source: 200,
	tag: 64,
	tags: 8,
	workstream: 200,
} as const;

const KINDS: ReadonlySet<string> = new Set<MemoryKind>(["finding", "gotcha", "outcome", "pointer"]);

/** Schema versions, applied in order; `PRAGMA user_version` records how many ran. */
const MIGRATIONS: readonly string[] = [
	`CREATE TABLE entries (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		kind TEXT NOT NULL CHECK (kind IN ('finding', 'gotcha', 'outcome', 'pointer')),
		text TEXT NOT NULL,
		source TEXT NOT NULL,
		tags TEXT NOT NULL DEFAULT '[]',
		workstream TEXT,
		created_at TEXT NOT NULL,
		expires_at TEXT NOT NULL
	);
	CREATE INDEX entries_expires ON entries (expires_at);
	CREATE INDEX entries_kind ON entries (kind, id);`,
];

type Row = Record<string, SQLInputValue>;

function text(value: SQLInputValue | undefined): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function withinLimit(value: string, field: string, max: number): string {
	if (value.length > max) throw new MemoryError(`${field} is longer than ${max} characters`);
	return value;
}

/** A trimmed non-empty string of at most `max` characters, or a `MemoryError` naming the field. */
function required(value: string, field: string, max: number): string {
	const trimmed = value.trim();
	if (!trimmed) throw new MemoryError(`${field} is empty`);
	return withinLimit(trimmed, field, max);
}

/** Trimmed, or null when blank or absent; at most `max` characters. */
function optional(value: string | null | undefined, field: string, max: number): string | null {
	const trimmed = value?.trim();
	return trimmed ? withinLimit(trimmed, field, max) : null;
}

function checkKind(value: string): MemoryKind {
	const kind = typeof value === "string" ? value.trim() : "";
	if (!KINDS.has(kind)) throw new MemoryError(`unknown kind: ${String(value)}`);
	return kind as MemoryKind;
}

function checkTtl(ttlMs: number | undefined): number {
	if (ttlMs === undefined) return DEFAULT_TTL_MS;
	if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS) {
		throw new MemoryError(`ttlMs must be a whole number from 1 to ${MAX_TTL_MS}`);
	}
	return ttlMs;
}

function checkLimit(limit: number | undefined): number {
	if (limit === undefined) return DEFAULT_LIMIT;
	if (!Number.isInteger(limit) || limit < 1) throw new MemoryError("limit must be a positive whole number");
	return Math.min(limit, MAX_LIMIT);
}

function cleanTags(tags: readonly string[] | undefined): string[] {
	if (tags === undefined) return [];
	if (!Array.isArray(tags)) throw new MemoryError("tags must be a list");
	const cleaned: string[] = [];
	for (const tag of tags) {
		const value = required(typeof tag === "string" ? tag : "", "a tag", LIMITS.tag);
		if (!cleaned.includes(value)) cleaned.push(value);
	}
	if (cleaned.length > LIMITS.tags) throw new MemoryError(`more than ${LIMITS.tags} tags`);
	return cleaned;
}

function parseTags(value: SQLInputValue | undefined): string[] {
	try {
		const parsed: unknown = JSON.parse(text(value) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : [];
	} catch {
		return [];
	}
}

function toEntry(row: Row): MemoryEntry {
	const entry: MemoryEntry = {
		id: Number(row.id),
		kind: (text(row.kind) as MemoryKind | undefined) ?? "finding",
		text: text(row.text) ?? "",
		source: text(row.source) ?? "",
		tags: parseTags(row.tags),
		createdAt: text(row.created_at) ?? "",
		expiresAt: text(row.expires_at) ?? "",
	};
	const workstream = text(row.workstream);
	if (workstream) entry.workstream = workstream;
	return entry;
}

interface FilterQuery {
	where: string;
	values: SQLInputValue[];
	limit: number;
}

function buildFilter(filter: MemoryFilter, now: string): FilterQuery {
	const where: string[] = ["expires_at > ?"];
	const values: SQLInputValue[] = [now];
	if (filter.kind !== undefined) {
		where.push("kind = ?");
		values.push(checkKind(filter.kind));
	}
	if (filter.workstream !== undefined) {
		const workstream = optional(filter.workstream, "workstream", LIMITS.workstream);
		if (workstream) {
			where.push("workstream = ?");
			values.push(workstream);
		}
	}
	if (filter.tag !== undefined) {
		const tag = optional(filter.tag, "tag", LIMITS.tag);
		if (tag) {
			where.push("EXISTS (SELECT 1 FROM json_each(entries.tags) AS j WHERE lower(j.value) = lower(?))");
			values.push(tag);
		}
	}
	return { where: where.join(" AND "), values, limit: checkLimit(filter.limit) };
}

/**
 * An open memory store. Methods are synchronous (node:sqlite is), validate
 * their input and throw `MemoryError` on bad input or a missing record. Call
 * `close()` when done.
 */
export class MemoryStore {
	readonly path: string;
	private readonly db: DatabaseSync;
	private readonly clock: () => Date;

	constructor(db: DatabaseSync, path: string, now: () => Date = () => new Date()) {
		this.db = db;
		this.path = path;
		this.clock = now;
	}

	/** The store's clock. */
	now(): Date {
		return this.clock();
	}

	private stamp(): string {
		return this.clock().toISOString();
	}

	private checkpoint(): void {
		try {
			this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
		} catch {
			// Another connection is reading; a later checkpoint clears the WAL.
		}
	}

	private countEntries(): number {
		const row = this.db.prepare("SELECT COUNT(*) AS count FROM entries").get() as Row | undefined;
		return Number(row?.count ?? 0);
	}

	private trimOldest(count: number): number {
		if (count <= 0) return 0;
		return Number(
			this.db.prepare("DELETE FROM entries WHERE id IN (SELECT id FROM entries ORDER BY id ASC LIMIT ?)").run(count)
				.changes,
		);
	}

	/** Save one bounded entry, pruning expired rows first and trimming the oldest above the cap. */
	save(input: NewMemoryEntry): MemoryEntry {
		const kind = checkKind(input.kind);
		const value = required(input.text, "text", LIMITS.text);
		const source = required(input.source, "source", LIMITS.source);
		const tags = cleanTags(input.tags);
		const workstream = optional(input.workstream, "workstream", LIMITS.workstream);
		const ttlMs = checkTtl(input.ttlMs);
		this.prune();
		const created = this.now();
		const createdAt = created.toISOString();
		const expiresAt = new Date(created.getTime() + ttlMs).toISOString();
		const result = this.db
			.prepare(
				`INSERT INTO entries (kind, text, source, tags, workstream, created_at, expires_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(kind, value, source, JSON.stringify(tags), workstream, createdAt, expiresAt);
		const excess = this.countEntries() - MAX_ENTRIES;
		if (excess > 0 && this.trimOldest(excess) > 0) this.checkpoint();
		const entry: MemoryEntry = {
			id: Number(result.lastInsertRowid),
			kind,
			text: value,
			source,
			tags,
			createdAt,
			expiresAt,
		};
		if (workstream) entry.workstream = workstream;
		return entry;
	}

	getEntry(id: number): MemoryEntry {
		const row = this.db.prepare("SELECT * FROM entries WHERE id = ? AND expires_at > ?").get(id, this.stamp()) as
			| Row
			| undefined;
		if (!row) throw new MemoryError(`memory entry #${id} not found or expired`);
		return toEntry(row);
	}

	/** Unexpired entries, newest first, filtered by kind, workstream and exact case-insensitive tag. */
	listEntries(filter: MemoryFilter = {}): MemoryEntry[] {
		const { where, values, limit } = buildFilter(filter, this.stamp());
		const rows = this.db
			.prepare(`SELECT * FROM entries WHERE ${where} ORDER BY id DESC LIMIT ?`)
			.all(...values, limit) as Row[];
		return rows.map(toEntry);
	}

	/** Unexpired entries whose text or one tag value contains `query`, case-insensitively. */
	searchEntries(query: string, filter: MemoryFilter = {}): MemoryEntry[] {
		const q = typeof query === "string" ? query.trim() : "";
		if (!q) throw new MemoryError("query is empty");
		const { where, values, limit } = buildFilter(filter, this.stamp());
		const match =
			"(instr(lower(entries.text), lower(?)) > 0 OR EXISTS (SELECT 1 FROM json_each(entries.tags) AS j WHERE instr(lower(j.value), lower(?)) > 0))";
		const rows = this.db
			.prepare(`SELECT * FROM entries WHERE ${where} AND ${match} ORDER BY id DESC LIMIT ?`)
			.all(...values, q, q, limit) as Row[];
		return rows.map(toEntry);
	}

	/** Delete one entry only when it belongs to `source`; refuse missing, expired or another writer's row. */
	forgetEntry(id: number, source: string): void {
		const src = required(source, "source", LIMITS.source);
		const now = this.stamp();
		const changes = Number(
			this.db.prepare("DELETE FROM entries WHERE id = ? AND source = ? AND expires_at > ?").run(id, src, now)
				.changes,
		);
		if (changes === 0) {
			const row = this.db.prepare("SELECT source, expires_at FROM entries WHERE id = ?").get(id) as Row | undefined;
			if (!row) throw new MemoryError(`memory entry #${id} not found`);
			if ((text(row.expires_at) ?? "") <= now) throw new MemoryError(`memory entry #${id} has expired`);
			throw new MemoryError(`memory entry #${id} was saved by another source`);
		}
		this.checkpoint();
	}

	/**
	 * Delete one entry by id regardless of source or expiry; throw `MemoryError`
	 * when no row matched. This is the user-facing `/memory` command's path:
	 * agents and tools must keep the source-scoped `forgetEntry` rule.
	 */
	deleteEntry(id: number): void {
		const changes = Number(this.db.prepare("DELETE FROM entries WHERE id = ?").run(id).changes);
		if (changes === 0) throw new MemoryError(`memory entry #${id} not found`);
		this.checkpoint();
	}

	/**
	 * Delete every entry, regardless of source or expiry, and return how many
	 * were removed. This is the user-facing `/memory clear` command's path;
	 * agents and tools must keep the source-scoped `forgetEntry` rule.
	 */
	clear(): number {
		const changes = Number(this.db.prepare("DELETE FROM entries").run().changes);
		if (changes > 0) this.checkpoint();
		return changes;
	}

	/** Delete expired rows and trim the oldest rows above the cap; checkpoint when rows were deleted. */
	prune(): PruneResult {
		const expired = Number(this.db.prepare("DELETE FROM entries WHERE expires_at <= ?").run(this.stamp()).changes);
		const excess = this.countEntries() - MAX_ENTRIES;
		const trimmed = excess > 0 ? this.trimOldest(excess) : 0;
		if (expired + trimmed > 0) this.checkpoint();
		return { expired, trimmed };
	}

	/**
	 * A number that changes when another connection commits to the file. A view
	 * polls it to know when to redraw; this connection's own writes do not change it.
	 */
	dataVersion(): number {
		return Number((this.db.prepare("PRAGMA data_version").get() as Row | undefined)?.data_version ?? 0);
	}

	close(): void {
		if (this.db.isOpen) this.db.close();
	}
}

function schemaVersion(db: DatabaseSync): number {
	const version = Number((db.prepare("PRAGMA user_version").get() as Row | undefined)?.user_version ?? 0);
	if (version > MIGRATIONS.length) {
		throw new MemoryError(
			`the memory database is schema ${version}, newer than this code knows (${MIGRATIONS.length})`,
		);
	}
	return version;
}

/**
 * Apply the pending migrations, one transaction each. The version is read again
 * under the write lock, so two processes opening a new store at once do not both
 * run the same migration.
 */
function migrate(db: DatabaseSync): void {
	while (schemaVersion(db) < MIGRATIONS.length) {
		db.exec("BEGIN IMMEDIATE");
		try {
			const v = schemaVersion(db);
			if (v < MIGRATIONS.length) {
				db.exec(MIGRATIONS[v]);
				db.exec(`PRAGMA user_version = ${v + 1}`);
			}
			db.exec("COMMIT");
		} catch (e) {
			db.exec("ROLLBACK");
			throw e;
		}
	}
}

/**
 * Keep memory private: the folder 0700, the database and its WAL/SHM files 0600.
 * `mkdirSync`'s mode only applies to a folder it creates, and SQLite creates its
 * files with the umask, so both are set here. A file owned by someone else cannot
 * be changed; that is left to the file system to refuse.
 */
function restrictPermissions(path: string): void {
	const targets: Array<[string, number]> = [
		[dirname(path), 0o700],
		[path, 0o600],
		[`${path}-wal`, 0o600],
		[`${path}-shm`, 0o600],
	];
	for (const [target, mode] of targets) {
		try {
			if (existsSync(target)) chmodSync(target, mode);
		} catch {
			// Not ours to change.
		}
	}
}

export interface OpenMemoryOptions {
	/** Database file; `":memory:"` for a throwaway store. Default: `defaultMemoryPath()`. */
	path?: string;
	/** Clock, for tests. */
	now?: () => Date;
}

function isBusyError(error: unknown): boolean {
	const candidate = error as { errcode?: number; message?: string } | undefined;
	return (
		candidate?.errcode === 5 ||
		candidate?.errcode === 6 ||
		/database is (locked|busy)/i.test(candidate?.message ?? "")
	);
}

/** Switching a new database to WAL can return SQLITE_BUSY before the busy handler runs, so retry briefly. */
async function enableWal(db: DatabaseSync): Promise<void> {
	const deadline = Date.now() + BUSY_TIMEOUT_MS;
	for (;;) {
		try {
			db.exec("PRAGMA journal_mode = WAL");
			return;
		} catch (error) {
			if (!isBusyError(error) || Date.now() >= deadline) throw error;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}
}

/**
 * Open (and create or migrate) the memory store. WAL mode and a busy timeout
 * let several processes — Pi sessions and local agents — write at once. Expired
 * rows and excess entries are pruned on open.
 */
export async function openMemory(options: OpenMemoryOptions = {}): Promise<MemoryStore> {
	const path = options.path ?? defaultMemoryPath();
	const { DatabaseSync } = await loadSqlite();
	if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
	try {
		if (path !== ":memory:") await enableWal(db);
		// Deleted memory text is overwritten, not left in free pages.
		db.exec("PRAGMA secure_delete = ON");
		migrate(db);
		if (path !== ":memory:") restrictPermissions(path);
	} catch (e) {
		db.close();
		throw e;
	}
	const store = new MemoryStore(db, path, options.now);
	try {
		store.prune();
	} catch (e) {
		store.close();
		throw e;
	}
	return store;
}
