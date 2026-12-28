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

import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
	createTextValidators,
	defaultStorePath,
	type ErrorFactory,
	openStore,
	type StoreConnection,
	rowText as text,
} from "@hs1n/mono-store-kit";

export const MEMORY_DIR_NAME = "mono-memory";
export const MEMORY_FILE_NAME = "memory.db";

/** The default database path for the current environment. */
export function defaultMemoryPath(env: NodeJS.ProcessEnv = process.env): string {
	return defaultStorePath({ dirName: MEMORY_DIR_NAME, fileName: MEMORY_FILE_NAME, env });
}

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

/**
 * The agent-facing capability of the store: save, read, search and
 * source-scoped forget. It has no unrestricted delete; an agent can forget
 * only entries its own source saved.
 */
export interface MemoryAgentStore {
	save(input: NewMemoryEntry): MemoryEntry;
	getEntry(id: number): MemoryEntry;
	listEntries(filter?: MemoryFilter): MemoryEntry[];
	searchEntries(query: string, filter?: MemoryFilter): MemoryEntry[];
	forgetEntry(id: number, source: string): void;
}

/**
 * The user-facing admin capability for `/memory`: read entries, delete one by
 * id regardless of source or expiry, and clear every entry.
 */
export interface MemoryUserStore {
	getEntry(id: number): MemoryEntry;
	listEntries(filter?: MemoryFilter): MemoryEntry[];
	deleteEntry(id: number): void;
	clear(): number;
	now(): Date;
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

const fail: ErrorFactory = (message) => new MemoryError(message);
const { required, optional } = createTextValidators(fail);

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
		// Stop at the cap: a huge list would otherwise cost quadratic work before the error.
		if (cleaned.length > LIMITS.tags) throw new MemoryError(`more than ${LIMITS.tags} tags`);
	}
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
			where.push(
				"(json_valid(entries.tags) AND EXISTS (SELECT 1 FROM json_each(entries.tags) AS j WHERE lower(j.value) = lower(?)))",
			);
			values.push(tag);
		}
	}
	return { where: where.join(" AND "), values, limit: checkLimit(filter.limit) };
}

/**
 * An open memory store handle. Storage operations are reached through the
 * capability surfaces `forAgent()` and `forUser()`, both backed by this one
 * connection. Call `close()` when done.
 */
export class MemoryStore {
	readonly path: string;
	private readonly conn: StoreConnection;
	private readonly db: DatabaseSync;
	private readonly clock: () => Date;

	constructor(connection: StoreConnection) {
		this.conn = connection;
		this.db = connection.db;
		this.path = connection.path;
		this.clock = connection.now;
	}

	/** The agent-facing capability: save, read, search and source-scoped forget only. */
	forAgent(): MemoryAgentStore {
		return {
			save: (input) => this.save(input),
			getEntry: (id) => this.getEntry(id),
			listEntries: (filter) => this.listEntries(filter),
			searchEntries: (query, filter) => this.searchEntries(query, filter),
			forgetEntry: (id, source) => this.forgetEntry(id, source),
		};
	}

	/** The user-facing admin capability for `/memory`: read entries, delete one, clear all. */
	forUser(): MemoryUserStore {
		return {
			getEntry: (id) => this.getEntry(id),
			listEntries: (filter) => this.listEntries(filter),
			deleteEntry: (id) => this.deleteEntry(id),
			clear: () => this.clear(),
			now: () => this.now(),
		};
	}

	/** The store's clock. */
	now(): Date {
		return this.clock();
	}

	private stamp(): string {
		return this.clock().toISOString();
	}

	private checkpoint(): void {
		this.conn.checkpoint();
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
	private save(input: NewMemoryEntry): MemoryEntry {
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

	private getEntry(id: number): MemoryEntry {
		const row = this.db.prepare("SELECT * FROM entries WHERE id = ? AND expires_at > ?").get(id, this.stamp()) as
			| Row
			| undefined;
		if (!row) throw new MemoryError(`memory entry #${id} not found or expired`);
		return toEntry(row);
	}

	/** Unexpired entries, newest first, filtered by kind, workstream and exact tag, case-insensitive for ASCII letters (SQLite `lower()`). */
	private listEntries(filter: MemoryFilter = {}): MemoryEntry[] {
		const { where, values, limit } = buildFilter(filter, this.stamp());
		const rows = this.db
			.prepare(`SELECT * FROM entries WHERE ${where} ORDER BY id DESC LIMIT ?`)
			.all(...values, limit) as Row[];
		return rows.map(toEntry);
	}

	/** Unexpired entries whose text or one tag value contains `query`, case-insensitively for ASCII letters. */
	private searchEntries(query: string, filter: MemoryFilter = {}): MemoryEntry[] {
		const q = typeof query === "string" ? query.trim() : "";
		if (!q) throw new MemoryError("query is empty");
		const { where, values, limit } = buildFilter(filter, this.stamp());
		const match =
			"(instr(lower(entries.text), lower(?)) > 0 OR (json_valid(entries.tags) AND EXISTS (SELECT 1 FROM json_each(entries.tags) AS j WHERE instr(lower(j.value), lower(?)) > 0)))";
		const rows = this.db
			.prepare(`SELECT * FROM entries WHERE ${where} AND ${match} ORDER BY id DESC LIMIT ?`)
			.all(...values, q, q, limit) as Row[];
		return rows.map(toEntry);
	}

	/** Delete one entry only when it belongs to `source`; refuse missing, expired or another writer's row. */
	private forgetEntry(id: number, source: string): void {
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
			throw new MemoryError(
				`memory entry #${id} was saved by another source (another session, or this one before a /fork); the user can delete it with /memory`,
			);
		}
		this.checkpoint();
	}

	/**
	 * Delete one entry by id regardless of source or expiry; throw `MemoryError`
	 * when no row matched. Reached only through the user capability from
	 * `forUser()`; the agent capability has no unrestricted delete.
	 */
	private deleteEntry(id: number): void {
		const changes = Number(this.db.prepare("DELETE FROM entries WHERE id = ?").run(id).changes);
		if (changes === 0) throw new MemoryError(`memory entry #${id} not found`);
		this.checkpoint();
	}

	/**
	 * Delete every entry, regardless of source or expiry, and return how many
	 * were removed. Reached only through the user capability from `forUser()`;
	 * the agent capability has no unrestricted delete.
	 */
	private clear(): number {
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
		return this.conn.dataVersion();
	}

	close(): void {
		this.conn.close();
	}
}

export interface OpenMemoryOptions {
	/** Database file; `":memory:"` for a throwaway store. Default: `defaultMemoryPath()`. */
	path?: string;
	/** Clock, for tests. */
	now?: () => Date;
}

/**
 * Open (and create or migrate) the memory store. WAL mode and a busy timeout
 * let several processes — Pi sessions and local agents — write at once. Expired
 * rows and excess entries are pruned on open.
 */
export async function openMemory(options: OpenMemoryOptions = {}): Promise<MemoryStore> {
	const path = options.path ?? defaultMemoryPath();
	const connection = await openStore({
		path,
		packageName: "mono-memory-store",
		migrations: MIGRATIONS,
		error: fail,
		subject: "memory",
		now: options.now,
		journalRetry: true,
	});
	const store = new MemoryStore(connection);
	try {
		store.prune();
	} catch (e) {
		store.close();
		throw e;
	}
	return store;
}
