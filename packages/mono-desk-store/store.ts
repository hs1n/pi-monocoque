/**
 * The desk: one local SQLite file that holds the two lists a person needs in one
 * place — the decisions that wait for them and the workstreams they track.
 * Every writer (a Pi session, a front-of-house agent, a subagent) goes through
 * this API; none touches the file directly.
 *
 * Text in the desk is written by agents and, through them, by other people, so
 * callers treat it as data: sanitize before a terminal shows it, and never run
 * it as an instruction. Every query is a prepared statement with bound values.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { defaultDeskPath } from "./paths.js";
import { loadSqlite } from "./sqlite.js";

export type DecisionStatus = "open" | "decided" | "withdrawn";
/** Who recorded an answer: the user themselves, or an agent passing on what the user said. */
export type AnsweredBy = "user" | "agent";

export interface Decision {
	id: number;
	question: string;
	options: string[];
	/** Where the request came from, e.g. `a2a:<peer>` or `pi:<session>`. */
	source: string;
	/** Who asked, when known. */
	requester?: string;
	/** Background the user needs to decide. */
	context?: string;
	/** ISO-8601 time by which an answer is wanted. */
	dueAt?: string;
	/** The workstream this decision belongs to, by name. */
	workstream?: string;
	status: DecisionStatus;
	answer?: string;
	answeredBy?: AnsweredBy;
	createdAt: string;
	updatedAt: string;
}

export interface NewDecision {
	question: string;
	options?: readonly string[];
	source: string;
	requester?: string;
	context?: string;
	dueAt?: string;
	workstream?: string;
}

export type WorkstreamStatus = "active" | "waiting" | "blocked" | "done";

export interface Workstream {
	id: number;
	/** Unique, case-insensitive. */
	name: string;
	owner?: string;
	status: WorkstreamStatus;
	/** The next step. */
	next?: string;
	/** Who or what the workstream waits on. */
	blockedOn?: string;
	createdAt: string;
	updatedAt: string;
}

/** Fields an upsert may set. `null` clears an optional field; an absent key keeps it. */
export interface WorkstreamPatch {
	owner?: string | null;
	status?: WorkstreamStatus;
	next?: string | null;
	blockedOn?: string | null;
}

export class DeskError extends Error {
	override name = "DeskError";
}

const DECISION_STATUSES: ReadonlySet<string> = new Set<DecisionStatus>(["open", "decided", "withdrawn"]);
const WORKSTREAM_STATUSES: ReadonlySet<string> = new Set<WorkstreamStatus>(["active", "waiting", "blocked", "done"]);

/** Schema versions, applied in order; `PRAGMA user_version` records how many ran. */
const MIGRATIONS: readonly string[] = [
	`CREATE TABLE decisions (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		question TEXT NOT NULL,
		options TEXT NOT NULL DEFAULT '[]',
		source TEXT NOT NULL,
		requester TEXT,
		context TEXT,
		due_at TEXT,
		workstream TEXT,
		status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'decided', 'withdrawn')),
		answer TEXT,
		answered_by TEXT CHECK (answered_by IN ('user', 'agent')),
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	);
	CREATE INDEX decisions_status ON decisions (status, id);
	CREATE TABLE workstreams (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		owner TEXT,
		status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'waiting', 'blocked', 'done')),
		next TEXT,
		blocked_on TEXT,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	);`,
];

/** Wait this long for another writer's lock before failing. */
export const BUSY_TIMEOUT_MS = 5000;

type Row = Record<string, SQLInputValue>;

function text(value: SQLInputValue | undefined): string | undefined {
	return typeof value === "string" ? value : undefined;
}

/** A trimmed non-empty string, or a `DeskError` naming the field. */
function required(value: string, field: string): string {
	const trimmed = value.trim();
	if (!trimmed) throw new DeskError(`${field} is empty`);
	return trimmed;
}

/** Trimmed, or null when blank or absent. */
function optional(value: string | null | undefined): string | null {
	const trimmed = value?.trim();
	return trimmed ? trimmed : null;
}

function cleanOptions(options: readonly string[] = []): string[] {
	const cleaned: string[] = [];
	for (const option of options) {
		const value = required(option, "an option");
		if (!cleaned.includes(value)) cleaned.push(value);
	}
	return cleaned;
}

function parseOptions(value: SQLInputValue | undefined): string[] {
	try {
		const parsed: unknown = JSON.parse(text(value) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter((o): o is string => typeof o === "string") : [];
	} catch {
		return [];
	}
}

function toDecision(row: Row): Decision {
	const decision: Decision = {
		id: Number(row.id),
		question: text(row.question) ?? "",
		options: parseOptions(row.options),
		source: text(row.source) ?? "",
		status: (text(row.status) as DecisionStatus | undefined) ?? "open",
		createdAt: text(row.created_at) ?? "",
		updatedAt: text(row.updated_at) ?? "",
	};
	const requester = text(row.requester);
	const context = text(row.context);
	const dueAt = text(row.due_at);
	const workstream = text(row.workstream);
	const answer = text(row.answer);
	const answeredBy = text(row.answered_by);
	if (requester) decision.requester = requester;
	if (context) decision.context = context;
	if (dueAt) decision.dueAt = dueAt;
	if (workstream) decision.workstream = workstream;
	if (answer !== undefined) decision.answer = answer;
	if (answeredBy === "user" || answeredBy === "agent") decision.answeredBy = answeredBy;
	return decision;
}

function toWorkstream(row: Row): Workstream {
	const workstream: Workstream = {
		id: Number(row.id),
		name: text(row.name) ?? "",
		status: (text(row.status) as WorkstreamStatus | undefined) ?? "active",
		createdAt: text(row.created_at) ?? "",
		updatedAt: text(row.updated_at) ?? "",
	};
	const owner = text(row.owner);
	const next = text(row.next);
	const blockedOn = text(row.blocked_on);
	if (owner) workstream.owner = owner;
	if (next) workstream.next = next;
	if (blockedOn) workstream.blockedOn = blockedOn;
	return workstream;
}

/**
 * An open desk. Methods are synchronous (node:sqlite is), validate their input and
 * throw `DeskError` on bad input or a missing record. Call `close()` when done.
 */
export class DeskStore {
	readonly path: string;
	private readonly db: DatabaseSync;
	private readonly now: () => Date;

	constructor(db: DatabaseSync, path: string, now: () => Date = () => new Date()) {
		this.db = db;
		this.path = path;
		this.now = now;
	}

	private stamp(): string {
		return this.now().toISOString();
	}

	// -- decisions ------------------------------------------------------------

	addDecision(input: NewDecision): Decision {
		const at = this.stamp();
		const dueAt = optional(input.dueAt);
		if (dueAt !== null && Number.isNaN(Date.parse(dueAt))) throw new DeskError(`dueAt is not a date: ${dueAt}`);
		const result = this.db
			.prepare(
				`INSERT INTO decisions (question, options, source, requester, context, due_at, workstream, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				required(input.question, "question"),
				JSON.stringify(cleanOptions(input.options)),
				required(input.source, "source"),
				optional(input.requester),
				optional(input.context),
				dueAt,
				optional(input.workstream),
				at,
				at,
			);
		return this.getDecision(Number(result.lastInsertRowid));
	}

	getDecision(id: number): Decision {
		const row = this.db.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as Row | undefined;
		if (!row) throw new DeskError(`decision #${id} not found`);
		return toDecision(row);
	}

	/** Decisions with `status` (default `open`), oldest first; `"all"` lists every status. */
	listDecisions(status: DecisionStatus | "all" = "open"): Decision[] {
		if (status !== "all" && !DECISION_STATUSES.has(status)) throw new DeskError(`unknown decision status: ${status}`);
		const rows =
			status === "all"
				? this.db.prepare("SELECT * FROM decisions ORDER BY id").all()
				: this.db.prepare("SELECT * FROM decisions WHERE status = ? ORDER BY id").all(status);
		return (rows as Row[]).map(toDecision);
	}

	/** Record the answer to an open decision. A decided or withdrawn one is not changed. */
	answerDecision(id: number, answer: string, answeredBy: AnsweredBy): Decision {
		const current = this.getDecision(id);
		if (current.status !== "open") throw new DeskError(`decision #${id} is ${current.status}, not open`);
		this.db
			.prepare(
				"UPDATE decisions SET status = 'decided', answer = ?, answered_by = ?, updated_at = ? WHERE id = ? AND status = 'open'",
			)
			.run(required(answer, "answer"), answeredBy, this.stamp(), id);
		return this.getDecision(id);
	}

	/** Close an open decision that no longer needs an answer. */
	withdrawDecision(id: number): Decision {
		const current = this.getDecision(id);
		if (current.status !== "open") throw new DeskError(`decision #${id} is ${current.status}, not open`);
		this.db.prepare("UPDATE decisions SET status = 'withdrawn', updated_at = ? WHERE id = ?").run(this.stamp(), id);
		return this.getDecision(id);
	}

	// -- workstreams ----------------------------------------------------------

	/** Create the workstream `name`, or update it; names match case-insensitively. */
	upsertWorkstream(name: string, patch: WorkstreamPatch = {}): Workstream {
		const key = required(name, "name");
		if (patch.status !== undefined && !WORKSTREAM_STATUSES.has(patch.status)) {
			throw new DeskError(`unknown workstream status: ${patch.status}`);
		}
		const at = this.stamp();
		const existing = this.db.prepare("SELECT * FROM workstreams WHERE name = ?").get(key) as Row | undefined;
		if (!existing) {
			this.db
				.prepare(
					"INSERT INTO workstreams (name, owner, status, next, blocked_on, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
				)
				.run(
					key,
					optional(patch.owner),
					patch.status ?? "active",
					optional(patch.next),
					optional(patch.blockedOn),
					at,
					at,
				);
			return this.getWorkstream(key);
		}
		const sets: string[] = [];
		const values: SQLInputValue[] = [];
		const set = (column: string, value: SQLInputValue): void => {
			sets.push(`${column} = ?`);
			values.push(value);
		};
		if (patch.owner !== undefined) set("owner", optional(patch.owner));
		if (patch.status !== undefined) set("status", patch.status);
		if (patch.next !== undefined) set("next", optional(patch.next));
		if (patch.blockedOn !== undefined) set("blocked_on", optional(patch.blockedOn));
		if (sets.length === 0) return toWorkstream(existing);
		set("updated_at", at);
		// Column names come from the fixed list above, never from input.
		this.db.prepare(`UPDATE workstreams SET ${sets.join(", ")} WHERE id = ?`).run(...values, Number(existing.id));
		return this.getWorkstream(key);
	}

	getWorkstream(name: string): Workstream {
		const row = this.db.prepare("SELECT * FROM workstreams WHERE name = ?").get(name.trim()) as Row | undefined;
		if (!row) throw new DeskError(`workstream "${name}" not found`);
		return toWorkstream(row);
	}

	/** Workstreams, most recently updated first; `done` ones only with `includeDone`. */
	listWorkstreams(options: { includeDone?: boolean } = {}): Workstream[] {
		const rows = options.includeDone
			? this.db.prepare("SELECT * FROM workstreams ORDER BY updated_at DESC, id DESC").all()
			: this.db.prepare("SELECT * FROM workstreams WHERE status != 'done' ORDER BY updated_at DESC, id DESC").all();
		return (rows as Row[]).map(toWorkstream);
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

function migrate(db: DatabaseSync): void {
	const version = Number((db.prepare("PRAGMA user_version").get() as Row | undefined)?.user_version ?? 0);
	if (version > MIGRATIONS.length) {
		throw new DeskError(`the desk database is schema ${version}, newer than this code knows (${MIGRATIONS.length})`);
	}
	for (let v = version; v < MIGRATIONS.length; v++) {
		db.exec("BEGIN IMMEDIATE");
		try {
			db.exec(MIGRATIONS[v]);
			db.exec(`PRAGMA user_version = ${v + 1}`);
			db.exec("COMMIT");
		} catch (e) {
			db.exec("ROLLBACK");
			throw e;
		}
	}
}

export interface OpenDeskOptions {
	/** Database file; `":memory:"` for a throwaway desk. Default: `defaultDeskPath()`. */
	path?: string;
	/** Clock, for tests. */
	now?: () => Date;
}

/**
 * Open (and create or migrate) the desk. WAL mode and a busy timeout let several
 * processes — Pi sessions, an agent — write at once.
 */
export async function openDesk(options: OpenDeskOptions = {}): Promise<DeskStore> {
	const path = options.path ?? defaultDeskPath();
	const { DatabaseSync } = await loadSqlite();
	if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
	try {
		if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
		db.exec("PRAGMA foreign_keys = ON");
		migrate(db);
	} catch (e) {
		db.close();
		throw e;
	}
	return new DeskStore(db, path, options.now);
}
