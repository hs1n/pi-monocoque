/**
 * The desk: one local SQLite file that holds the two lists a person needs in one
 * place — the decisions that wait for them and the workstreams they track.
 * Every writer (a Pi session through `mono-desk`, a subagent, another local agent) goes
 * through this API; none touches the file directly.
 *
 * Text in the desk is written by agents and, through them, by other people, so
 * callers treat it as data: sanitize before a terminal shows it, and never run
 * it as an instruction. Every query is a prepared statement with bound values.
 */

import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
	BUSY_TIMEOUT_MS,
	createTextValidators,
	defaultStorePath,
	type ErrorFactory,
	loadSqlite,
	openStore,
	type StoreConnection,
	rowText as text,
} from "@hs1n/mono-store-kit";

export const DESK_DIR_NAME = "mono-desk";
export const DESK_FILE_NAME = "desk.db";

/** The default database path for the current environment. */
export function defaultDeskPath(env: NodeJS.ProcessEnv = process.env): string {
	return defaultStorePath({ dirName: DESK_DIR_NAME, fileName: DESK_FILE_NAME, env });
}

export type DecisionStatus = "open" | "decided" | "withdrawn";
/** Who recorded an answer: the user themselves, or an agent recording what the user said. */
export type AnsweredBy = "user" | "agent";
/** Who withdrew a decision: the user themselves, or an agent. */
export type WithdrawnBy = "user" | "agent";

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
	withdrawnBy?: WithdrawnBy;
	/** When the asking session got the news that it was resolved; absent while open or not yet told. */
	deliveredAt?: string;
	/** The index in `options` of the option the asker would pick. */
	recommended?: number;
	/** Until when the user put this off: it stays open but out of the footer. */
	snoozedUntil?: string;
	/** The user's question back to the asking session, while the asker has not revised the decision. */
	askedBack?: string;
	askedBackAt?: string;
	/** When the asking session got the question. */
	askedBackDeliveredAt?: string;
	/** When the asker last revised the question, context, options or recommendation. */
	revisedAt?: string;
	/**
	 * What the revisions changed since the decision was raised, merged across them:
	 * the user's question they answered, `recommendation "A" → "B"`, and which of
	 * the question, context and options changed. Raw text: clean it to show it.
	 */
	revisionNote?: string;
	/** Set for a copy of a question in a question dialog: answering it answers the dialog. */
	dialog?: DecisionDialog;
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
	/** The option the asker would pick: one of `options`, as given. */
	recommended?: string;
	/** Set for a copy of a question in a question dialog open in the asking session. */
	dialog?: DecisionDialog;
}

/** The question dialog a decision copies one question of. */
export interface DecisionDialog {
	/** The dialog's tool call id. */
	call: string;
	/** The question's index in the dialog. */
	index: number;
}

/** What the asker may change in an open decision; absent fields stay. */
export interface DecisionRevision {
	question?: string;
	context?: string;
	options?: readonly string[];
	/** One of the options (the new ones, when given), or "" to clear it. */
	recommended?: string;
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
	/** The source (`pi:<session id>`) of the session that last tracked it; a user edit keeps it. */
	source?: string;
	/** When an agent last tracked it, even with nothing new; a user edit does not move it. */
	trackedAt?: string;
	/** The user's question to the session that tracks it; cleared by that session's next track after delivery. */
	asked?: string;
	askedAt?: string;
	askedDeliveredAt?: string;
	/** The tracking session's last reply to the user, and when. */
	reply?: string;
	repliedAt?: string;
	createdAt: string;
	updatedAt: string;
}

/** Who wrote a workstream change: an agent through the tool, or the user on the desk. */
export type WorkstreamWriter = { by: "agent"; source?: string } | { by: "user" };

/**
 * One change to a workstream, kept so the user can see what moved while they
 * were away. `next` and `blockedOn` are set only when that change set them
 * (`""` when it cleared them).
 */
export interface WorkstreamEvent {
	id: number;
	workstream: string;
	at: string;
	by: "agent" | "user";
	/** Undefined when the change created the workstream. */
	statusFrom?: WorkstreamStatus;
	statusTo: WorkstreamStatus;
	next?: string;
	blockedOn?: string;
	/** An agent's reply to the user (`track` with `reply`). */
	reply?: string;
	/** The user's question to the tracking session (`askWorkstream`); "" when they took it back. */
	asked?: string;
	/** The role of the live session that made an agent's change, when it had one. */
	role?: string;
}

/** What the session that tracks `workstream` was not told yet (`workstreamNews`). */
export interface WorkstreamNews {
	workstream: Workstream;
	/** The user's edits after the last one it was told of, oldest first, at most 20. */
	edits: WorkstreamEvent[];
	/** The user's question waits to be delivered to it. */
	asked: boolean;
}

/** Fields an upsert may set. `null` clears an optional field; an absent key keeps it. */
export interface WorkstreamPatch {
	owner?: string | null;
	status?: WorkstreamStatus;
	next?: string | null;
	blockedOn?: string | null;
	/** An agent's reply to the user, shown on the desk. Not with a user's write. */
	reply?: string;
}

/**
 * A goal's life. `active`, `blocked` and `exhausted` are open: a workstream has at
 * most one open goal. `achieved` and `cleared` are closed and never change again.
 */
export type GoalStatus = "active" | "blocked" | "achieved" | "cleared" | "exhausted";

/** One criterion of a goal, stored as given. */
export interface GoalCriterion {
	id: string;
	text: string;
	kind: "command" | "judgment";
	/** The shell command of a `command` criterion. */
	command?: string;
}

export interface Goal {
	id: number;
	/** The desk workstream the goal belongs to, by name. */
	workstream: string;
	title: string;
	criteria: GoalCriterion[];
	status: GoalStatus;
	/** The Pi session id that runs the checks. Not the workstream's owner or source. */
	ownerSession: string;
	maxTurns: number;
	continuations: number;
	costUsed: number;
	/** The cost used was added up to this entry time; absent before the first check (use `createdAt`). */
	costCheckedAt?: string;
	/** Stop when a criterion still fails after this many continuations that named it. */
	maxAttempts: number;
	/** Stop when the failed criteria did not get fewer for this many checks. */
	maxStaleRuns: number;
	/** Stop when the cost used reaches this many US dollars; absent: no cost limit. */
	maxCostUsd?: number;
	/** The judge model (`provider/id`) taken when the goal was set; absent: none was set. */
	judgeModel?: string;
	/** Stop at the first regression; taken when the goal was set. */
	stopOnRegression: boolean;
	/** The continuations that named each criterion, by criterion id. */
	attempts: Record<string, number>;
	/** The checks in a row where the failed criteria did not get fewer. */
	staleRuns: number;
	/** The ids of the criteria that the agent could fix and that failed at the last full check. */
	lastFailed?: string[];
	/** The desk decision opened when the goal stopped for the user. */
	decisionId?: number;
	blockedReason?: string;
	/** The commands the user accepted, and the folder they were accepted for. */
	acceptedCommands?: AcceptedCommands;
	createdAt: string;
	updatedAt: string;
}

/**
 * The commands the user accepted for a goal. `cwd` is the folder (a real path)
 * they were accepted for; `commands` maps a criterion id to the exact command text.
 */
export interface AcceptedCommands {
	cwd: string;
	commands: Record<string, string>;
}

export interface NewGoal {
	workstream: string;
	title: string;
	criteria: readonly GoalCriterion[];
	ownerSession: string;
	maxTurns: number;
	/** Default 2. */
	maxAttempts?: number;
	/** Default 2. */
	maxStaleRuns?: number;
	/** Absent: no cost limit. */
	maxCostUsd?: number;
	/** The judge model (`provider/id`); absent: none. */
	judgeModel?: string;
	/** Default true. */
	stopOnRegression?: boolean;
}

/** Fields `updateGoal` may set. `null` clears an optional field; an absent key keeps it. */
export interface GoalPatch {
	status?: GoalStatus;
	maxTurns?: number;
	continuations?: number;
	costUsed?: number;
	costCheckedAt?: string;
	attempts?: Record<string, number>;
	staleRuns?: number;
	lastFailed?: string[] | null;
	decisionId?: number | null;
	blockedReason?: string | null;
	acceptedCommands?: AcceptedCommands | null;
	judgeModel?: string | null;
}

export type GoalVerdictValue = "pass" | "fail" | "unknown";

/** One criterion's verdict at one check. */
export interface GoalVerdict {
	criterionId: string;
	verdict: GoalVerdictValue;
	reason: string;
	/** A pass that now fails. */
	regression?: boolean;
}

export interface GoalVerdictRecord extends GoalVerdict {
	goalId: number;
	/** The number of the check, from 1, per goal. */
	checkNo: number;
	at: string;
}

/**
 * `new`: started, no turn ended yet, so it does not wait for the user.
 * `waiting`: a question dialog is open in the session and waits for the user.
 */
export type SessionStatus = "new" | "working" | "idle" | "waiting";

/** A Pi session on this machine, as it last reported itself. */
export interface DeskSession {
	/** The Pi session id. */
	id: string;
	/** What the user calls it: `front`, `api`, `review`. */
	role: string;
	status: SessionStatus;
	cwd?: string;
	pid?: number;
	startedAt: string;
	heartbeatAt: string;
}

export interface SessionInput {
	id: string;
	role: string;
	status: SessionStatus;
	cwd?: string;
	pid?: number;
}

/** A role: what lands in a terminal title and the footer, so plain characters only. */
export const ROLE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
/** A session that has not reported for this long is gone (ended or crashed). */
export const SESSION_STALE_MS = 30_000;

/**
 * How long the user can take back an answer or a withdrawal. The asking session
 * is told only once this has passed, so an undo never reaches it.
 */
export const UNDO_MS = 10_000;

/**
 * True while the user can still take this resolution back: the user resolved it,
 * the asking session was not told yet, and `UNDO_MS` has not passed.
 */
export function isUndoable(d: Decision, now: Date, windowMs: number = UNDO_MS): boolean {
	if (d.status === "open" || d.deliveredAt !== undefined) return false;
	if (d.answeredBy !== "user" && d.withdrawnBy !== "user") return false;
	const at = Date.parse(d.updatedAt);
	return Number.isFinite(at) && now.getTime() - at < windowMs;
}
/** Rows of sessions gone for this long are deleted when another session registers. */
const SESSION_PRUNE_MS = 24 * 60 * 60 * 1000;
/** Closed decisions and done workstreams are deleted this many days after they last changed. */
export const RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `wrap`: the user asked every session to wrap up. `quiet`: the user turned the
 * bell off. `bell`: the creation time of the newest decision a session rang for.
 */
export type DeskMark = "wrap" | "quiet" | "bell";
const DESK_MARKS: ReadonlySet<string> = new Set<DeskMark>(["wrap", "quiet", "bell"]);

/** What `prune` deleted. */
export interface PruneResult {
	decisions: number;
	workstreams: number;
	/** Workstream change-log entries. */
	events: number;
	/** Achieved, cleared and exhausted goals, with their verdicts. */
	goals: number;
}

export class DeskError extends Error {
	override name = "DeskError";
}

/** `createGoal` refused: the open goal of `workstream` belongs to another session. */
export class GoalOwnedError extends DeskError {
	override name = "GoalOwnedError";
	readonly workstream: string;
	/** The status of that open goal; an exhausted one cannot be claimed. */
	readonly status: GoalStatus;
	constructor(workstream: string, status: GoalStatus) {
		super(`workstream "${workstream}" has an open goal of another session`);
		this.workstream = workstream;
		this.status = status;
	}
}

const DECISION_STATUSES: ReadonlySet<string> = new Set<DecisionStatus>(["open", "decided", "withdrawn"]);
const SESSION_STATUSES: ReadonlySet<string> = new Set<SessionStatus>(["new", "working", "idle", "waiting"]);
const WORKSTREAM_STATUSES: ReadonlySet<string> = new Set<WorkstreamStatus>(["active", "waiting", "blocked", "done"]);
const GOAL_STATUSES: ReadonlySet<string> = new Set<GoalStatus>([
	"active",
	"blocked",
	"achieved",
	"cleared",
	"exhausted",
]);
/** The statuses of a goal that still belongs to its workstream. */
const OPEN_GOAL_STATUSES = "('active', 'blocked', 'exhausted')";
const GOAL_VERDICTS: ReadonlySet<string> = new Set<GoalVerdictValue>(["pass", "fail", "unknown"]);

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
	`CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		role TEXT NOT NULL,
		status TEXT NOT NULL CHECK (status IN ('working', 'idle')),
		cwd TEXT,
		pane TEXT,
		pid INTEGER,
		started_at TEXT NOT NULL,
		heartbeat_at TEXT NOT NULL
	);`,
	// What the old `desk` CLI already announced (dropped by migration 6). Decisions open before this
	// migration count as announced, so an upgrade does not flood the user.
	`ALTER TABLE decisions ADD COLUMN notified_at TEXT;
	ALTER TABLE decisions ADD COLUMN overdue_notified_at TEXT;
	UPDATE decisions SET notified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
	UPDATE decisions SET overdue_notified_at = notified_at WHERE due_at IS NOT NULL AND due_at < notified_at;`,
	// Named points in time, such as the last wrap-up.
	`CREATE TABLE marks (
		name TEXT PRIMARY KEY,
		at TEXT NOT NULL
	);`,
	// Who withdrew a decision, kept like `answered_by`. Rows withdrawn before stay NULL.
	`ALTER TABLE decisions ADD COLUMN withdrawn_by TEXT CHECK (withdrawn_by IN ('user', 'agent'));`,
	// When the asking session got the news. Rows resolved before count as told, so an upgrade
	// does not replay old answers. The notice columns and the tmux pane go with the old CLI.
	// A session may also be `waiting`: SQLite cannot change a CHECK, so the table is rebuilt
	// and its rows kept.
	`ALTER TABLE decisions ADD COLUMN delivered_at TEXT;
	UPDATE decisions SET delivered_at = updated_at WHERE status != 'open';
	ALTER TABLE decisions DROP COLUMN notified_at;
	ALTER TABLE decisions DROP COLUMN overdue_notified_at;
	CREATE TABLE sessions_next (
		id TEXT PRIMARY KEY,
		role TEXT NOT NULL,
		status TEXT NOT NULL CHECK (status IN ('working', 'idle', 'waiting')),
		cwd TEXT,
		pid INTEGER,
		started_at TEXT NOT NULL,
		heartbeat_at TEXT NOT NULL
	);
	INSERT INTO sessions_next (id, role, status, cwd, pid, started_at, heartbeat_at)
		SELECT id, role, status, cwd, pid, started_at, heartbeat_at FROM sessions;
	DROP TABLE sessions;
	ALTER TABLE sessions_next RENAME TO sessions;`,
	// A session may also be `new`. The table is rebuilt again, as above.
	`CREATE TABLE sessions_next (
		id TEXT PRIMARY KEY,
		role TEXT NOT NULL,
		status TEXT NOT NULL CHECK (status IN ('new', 'working', 'idle', 'waiting')),
		cwd TEXT,
		pid INTEGER,
		started_at TEXT NOT NULL,
		heartbeat_at TEXT NOT NULL
	);
	INSERT INTO sessions_next (id, role, status, cwd, pid, started_at, heartbeat_at)
		SELECT id, role, status, cwd, pid, started_at, heartbeat_at FROM sessions;
	DROP TABLE sessions;
	ALTER TABLE sessions_next RENAME TO sessions;`,
	// The option the asking agent would pick (its index), and until when the user put a decision off.
	`ALTER TABLE decisions ADD COLUMN recommended INTEGER;
	ALTER TABLE decisions ADD COLUMN snoozed_until TEXT;`,
	// The user's question back to the asking session, when it reached that session, and when
	// the asker last revised the decision.
	`ALTER TABLE decisions ADD COLUMN asked_back TEXT;
	ALTER TABLE decisions ADD COLUMN asked_back_at TEXT;
	ALTER TABLE decisions ADD COLUMN asked_back_delivered_at TEXT;
	ALTER TABLE decisions ADD COLUMN revised_at TEXT;`,
	// A copy of one question of a question dialog open in the asking session: the dialog's
	// tool call id and the question's index in it.
	`ALTER TABLE decisions ADD COLUMN dialog_call TEXT;
	ALTER TABLE decisions ADD COLUMN dialog_index INTEGER;`,
	// The session that last tracked a workstream, and a log of its changes.
	`ALTER TABLE workstreams ADD COLUMN source TEXT;
	ALTER TABLE workstreams ADD COLUMN tracked_at TEXT;
	CREATE TABLE workstream_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		workstream TEXT NOT NULL,
		at TEXT NOT NULL,
		by TEXT NOT NULL CHECK (by IN ('agent', 'user')),
		status_from TEXT,
		status_to TEXT NOT NULL,
		next TEXT,
		blocked_on TEXT
	);
	CREATE INDEX workstream_events_at ON workstream_events (at);`,
	// The user's question to the session that tracks a workstream, and how far that
	// session has been told of the user's own edits (a workstream_events id).
	`ALTER TABLE workstreams ADD COLUMN asked TEXT;
	ALTER TABLE workstreams ADD COLUMN asked_at TEXT;
	ALTER TABLE workstreams ADD COLUMN asked_delivered_at TEXT;
	ALTER TABLE workstreams ADD COLUMN edits_delivered_id INTEGER;`,
	// The tracking session's last reply to the user, shown on the desk where they asked.
	`ALTER TABLE workstreams ADD COLUMN reply TEXT;
	ALTER TABLE workstreams ADD COLUMN replied_at TEXT;
	ALTER TABLE workstream_events ADD COLUMN reply TEXT;`,
	// The user's question in the change log, so the log reads as the question and its reply;
	// and the role of the session that made an agent's change, kept after that session ends.
	`ALTER TABLE workstream_events ADD COLUMN asked TEXT;
	ALTER TABLE workstream_events ADD COLUMN role TEXT;`,
	// What the last revision changed, so the user sees it before picking a choice that moved.
	"ALTER TABLE decisions ADD COLUMN revision_note TEXT;",
	// The goals of mono-goal, each named after a workstream, and the verdict history of their checks.
	// One goal per workstream is open (active, blocked or exhausted); owner_session is the Pi
	// session that runs its checks. accepted_commands holds the folder and the commands the user accepted.
	`CREATE TABLE goals (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		workstream TEXT NOT NULL COLLATE NOCASE,
		title TEXT NOT NULL,
		criteria TEXT NOT NULL,
		status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'achieved', 'cleared', 'exhausted')),
		owner_session TEXT NOT NULL,
		max_turns INTEGER NOT NULL,
		continuations INTEGER NOT NULL DEFAULT 0,
		cost_used REAL NOT NULL DEFAULT 0,
		decision_id INTEGER,
		blocked_reason TEXT,
		accepted_commands TEXT,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	);
	CREATE UNIQUE INDEX goals_open_workstream ON goals (workstream) WHERE status IN ('active', 'blocked', 'exhausted');
	CREATE INDEX goals_owner ON goals (owner_session, status);
	CREATE TABLE goal_verdicts (
		goal_id INTEGER NOT NULL,
		check_no INTEGER NOT NULL,
		criterion_id TEXT NOT NULL,
		verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'fail', 'unknown')),
		reason TEXT NOT NULL DEFAULT '',
		regression INTEGER NOT NULL DEFAULT 0 CHECK (regression IN (0, 1)),
		at TEXT NOT NULL,
		PRIMARY KEY (goal_id, check_no, criterion_id)
	);`,
	// The autonomy limits of a goal and their counters. attempts is JSON: criterion id to the
	// continuations that named it. last_failed is JSON: the failed ids of the last full check.
	// cost_checked_at is the newest session entry time already added to cost_used.
	`ALTER TABLE goals ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 2;
	ALTER TABLE goals ADD COLUMN max_stale INTEGER NOT NULL DEFAULT 2;
	ALTER TABLE goals ADD COLUMN max_cost REAL;
	ALTER TABLE goals ADD COLUMN attempts TEXT NOT NULL DEFAULT '{}';
	ALTER TABLE goals ADD COLUMN stale_runs INTEGER NOT NULL DEFAULT 0;
	ALTER TABLE goals ADD COLUMN last_failed TEXT;
	ALTER TABLE goals ADD COLUMN cost_checked_at TEXT;`,
	// The judge model and the regression rule, taken when the goal is set, so a config change
	// during a goal has no effect on it. judge_model NULL: no model was set, or a row from before.
	`ALTER TABLE goals ADD COLUMN judge_model TEXT;
	ALTER TABLE goals ADD COLUMN stop_on_regression INTEGER NOT NULL DEFAULT 1;`,
];

/** The schema version this code writes: the number of migrations. */
export const DESK_SCHEMA_VERSION = MIGRATIONS.length;

/** A question index of a dialog: a whole number from 0 to 99. */
function dialogIndex(index: number): number {
	if (!Number.isInteger(index) || index < 0 || index > 99) throw new DeskError("dialog index must be 0 to 99");
	return index;
}

/**
 * Longest text each field accepts, in characters. Desk text reaches every
 * session's context and the `/desk` dialog, so one huge record must not flood them.
 */
export const LIMITS = {
	question: 500,
	option: 200,
	options: 10,
	context: 4000,
	answer: 2000,
	reply: 300,
	source: 200,
	requester: 200,
	name: 200,
	owner: 200,
	next: 1000,
	blockedOn: 500,
	goalTitle: 4000,
	criterion: 4000,
	criteria: 100,
	criterionId: 50,
	/** The largest `maxTurns` and `continuations` of a goal. */
	maxTurns: 1000,
	/** The largest `maxAttempts` of a goal, and of one attempt count. */
	maxAttempts: 1000,
	/** The largest `maxStaleRuns` of a goal, and of its stale run count. */
	maxStaleRuns: 1000,
	/** The largest cost limit of a goal, in US dollars. */
	maxCostUsd: 1_000_000,
	blockedReason: 4000,
	verdictReason: 1000,
	/** The folder path of the accepted commands of a goal. */
	cwd: 4096,
	/** The judge model key (`provider/id`) of a goal. */
	judgeModel: 500,
} as const;

/**
 * At most this many open decisions from one source, and on the whole desk. A
 * looping or hijacked agent then cannot bury the user in decisions and notices.
 */
export const OPEN_LIMITS = { perSource: 20, total: 200 } as const;

/** A time as the store writes it (`toISOString`); anything else read back is treated as absent. */
const STORED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** A time as the store writes it, and a real one: `2026-99-99T…` has the shape but is refused. */
function isStoredTime(value: string): boolean {
	if (!STORED_TIME.test(value)) return false;
	const ms = Date.parse(value);
	return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

/** A stored time read back; another process may have written the file, so it is checked again. */
function storedTime(value: SQLInputValue | undefined): string | undefined {
	const t = text(value);
	return t !== undefined && STORED_TIME.test(t) ? t : undefined;
}

/** ISO-8601: a date, optionally with a time and an offset. Free text that `Date.parse` accepts is refused. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

type Row = Record<string, SQLInputValue>;

const fail: ErrorFactory = (message) => new DeskError(message);
const { required, optional } = createTextValidators(fail);

function cleanOptions(options: readonly string[] = []): string[] {
	const cleaned: string[] = [];
	for (const option of options) {
		const value = required(option, "an option", LIMITS.option);
		if (!cleaned.includes(value)) cleaned.push(value);
	}
	if (cleaned.length > LIMITS.options) throw new DeskError(`more than ${LIMITS.options} options`);
	return cleaned;
}

/**
 * A strict ISO-8601 date, normalized to UTC (`toISOString`); null when absent.
 * A calendar date that does not exist (`2026-02-31`) is refused rather than
 * rolled over. A date with no time means the end of that day in local time:
 * `Date.parse` would read it as UTC midnight, hours before the day even starts
 * west of UTC, and the decision would turn overdue the day before it is due.
 */
function isoDate(value: string | undefined, field: string): string | null {
	const trimmed = value?.trim();
	if (!trimmed) return null;
	const bad = (): DeskError => new DeskError(`${field} is not an ISO-8601 date, e.g. 2026-01-31T17:00:00Z`);
	if (!ISO_DATE.test(trimmed)) throw bad();
	const [y, m, d] = trimmed.slice(0, 10).split("-").map(Number);
	const day = new Date(Date.UTC(y, m - 1, d));
	if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) throw bad();
	if (trimmed.length === 10) return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
	const ms = Date.parse(trimmed);
	if (Number.isNaN(ms)) throw bad();
	return new Date(ms).toISOString();
}

function parseOptions(value: SQLInputValue | undefined): string[] {
	try {
		const parsed: unknown = JSON.parse(text(value) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter((o): o is string => typeof o === "string") : [];
	} catch {
		return [];
	}
}

/**
 * What the revisions of an open decision changed, stored as JSON and merged across
 * revisions, so a later one cannot wipe what an earlier one moved before the user looked:
 * the latest delivered question answered, the recommendation the decision was raised with
 * (`recFrom`, set once it moves), and which of question, context and options changed.
 */
interface RevisionLog {
	asked?: string;
	recFrom?: string | null;
	/** The context the decision was raised with, when a revision changed it: shown as "was". */
	contextFrom?: string;
	changed: string[];
}

const REVISED_FIELDS = ["question", "context", "options"] as const;

function readRevisionLog(raw: unknown): RevisionLog | undefined {
	if (typeof raw !== "string" || raw === "") return undefined;
	try {
		const value: unknown = JSON.parse(raw);
		if (typeof value !== "object" || value === null) return undefined;
		const v = value as Record<string, unknown>;
		const log: RevisionLog = {
			// Only the known fields, once each: a tampered row cannot grow the note.
			changed: Array.isArray(v.changed)
				? REVISED_FIELDS.filter((field) => (v.changed as unknown[]).includes(field))
				: [],
		};
		if (typeof v.asked === "string") log.asked = v.asked;
		if (typeof v.recFrom === "string" || v.recFrom === null) log.recFrom = v.recFrom;
		if (typeof v.contextFrom === "string") log.contextFrom = v.contextFrom;
		return log;
	} catch {
		return undefined;
	}
}

function mergeRevisionLog(
	previous: RevisionLog | undefined,
	before: Decision,
	after: { question: string; context: string | undefined; options: string[] },
): RevisionLog {
	const log: RevisionLog = { changed: [...(previous?.changed ?? [])] };
	const asked =
		before.askedBack !== undefined && before.askedBackDeliveredAt !== undefined ? before.askedBack : previous?.asked;
	if (asked !== undefined) log.asked = asked;
	// The first revision's "before" is what the decision was raised with: keep it.
	const was = before.recommended === undefined ? null : (before.options[before.recommended] ?? null);
	log.recFrom = previous && "recFrom" in previous ? (previous.recFrom ?? null) : was;
	const mark = (field: string, moved: boolean) => {
		if (moved && !log.changed.includes(field)) log.changed.push(field);
	};
	mark("question", after.question !== before.question);
	const contextMoved = (after.context ?? "") !== (before.context ?? "");
	mark("context", contextMoved);
	// As with the recommendation: the first context is the one to compare with, kept once.
	if (previous?.contextFrom !== undefined) log.contextFrom = previous.contextFrom;
	// Raised with none: "" stands for it, so a context added then taken out again reads as unchanged.
	else if (contextMoved && !previous?.changed.includes("context")) log.contextFrom = before.context ?? "";
	mark("options", JSON.stringify(after.options) !== JSON.stringify(before.options));
	return log;
}

/** `after you asked "Why?"; recommendation "A" → "B"; context changed`, or undefined. */
function revisionText(
	log: RevisionLog | undefined,
	options: string[],
	recommended: number | undefined,
	context: string | undefined,
): string | undefined {
	if (!log) return undefined;
	// One line: a context of several lines would read as escaped `\n` once quoted.
	const short = (value: string, max = 60): string => {
		const chars = Array.from(value.replace(/\s+/g, " ").trim());
		return JSON.stringify(chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join(""));
	};
	const parts: string[] = [];
	if (log.asked !== undefined) parts.push(`after you asked ${short(log.asked)}`);
	const now = recommended === undefined ? null : (options[recommended] ?? null);
	const from = log.recFrom ?? null;
	if ("recFrom" in log && from !== now) {
		parts.push(`recommendation ${from === null ? "none" : short(from)} → ${now === null ? "none" : short(now)}`);
	}
	for (const field of log.changed) if (field !== "context") parts.push(`${field} changed`);
	// Last, as the longest: a cut note keeps the rest. Moved back to what it was raised with: not changed.
	if (log.changed.includes("context")) {
		const from = log.contextFrom;
		// Raised with none: nothing to quote.
		if (from === undefined || (from === "" && context !== undefined)) parts.push("context changed");
		else if (from !== (context ?? "")) parts.push(`context changed (was ${short(from, 40)})`);
	}
	return parts.length > 0 ? parts.join("; ") : undefined;
}

function toDecision(row: Row): Decision {
	const decision: Decision = {
		id: Number(row.id),
		question: text(row.question) ?? "",
		options: parseOptions(row.options),
		source: text(row.source) ?? "",
		status: (text(row.status) as DecisionStatus | undefined) ?? "open",
		createdAt: storedTime(row.created_at) ?? "",
		updatedAt: storedTime(row.updated_at) ?? "",
	};
	const requester = text(row.requester);
	const context = text(row.context);
	const dueAt = storedTime(row.due_at);
	const workstream = text(row.workstream);
	const answer = text(row.answer);
	const answeredBy = text(row.answered_by);
	const withdrawnBy = text(row.withdrawn_by);
	const deliveredAt = storedTime(row.delivered_at);
	const recommended = row.recommended === null || row.recommended === undefined ? undefined : Number(row.recommended);
	const snoozedUntil = storedTime(row.snoozed_until);
	if (requester) decision.requester = requester;
	if (context) decision.context = context;
	if (dueAt) decision.dueAt = dueAt;
	if (workstream) decision.workstream = workstream;
	if (answer !== undefined) decision.answer = answer;
	if (answeredBy === "user" || answeredBy === "agent") decision.answeredBy = answeredBy;
	if (withdrawnBy === "user" || withdrawnBy === "agent") decision.withdrawnBy = withdrawnBy;
	if (deliveredAt) decision.deliveredAt = deliveredAt;
	// Checked again on read: another process may have written the file.
	if (
		recommended !== undefined &&
		Number.isInteger(recommended) &&
		recommended >= 0 &&
		recommended < decision.options.length
	) {
		decision.recommended = recommended;
	}
	if (snoozedUntil) decision.snoozedUntil = snoozedUntil;
	const askedBack = text(row.asked_back);
	const askedBackAt = storedTime(row.asked_back_at);
	if (askedBack !== undefined && askedBackAt) {
		decision.askedBack = askedBack;
		decision.askedBackAt = askedBackAt;
		const delivered = storedTime(row.asked_back_delivered_at);
		if (delivered) decision.askedBackDeliveredAt = delivered;
	}
	const revisedAt = storedTime(row.revised_at);
	if (revisedAt) decision.revisedAt = revisedAt;
	const revisionNote = revisionText(
		readRevisionLog(row.revision_note),
		decision.options,
		decision.recommended,
		decision.context,
	);
	if (revisionNote) decision.revisionNote = revisionNote;
	const call = text(row.dialog_call);
	const index = row.dialog_index;
	if (call && typeof index === "number" && Number.isInteger(index) && index >= 0) {
		decision.dialog = { call, index };
	}
	return decision;
}

function toWorkstream(row: Row): Workstream {
	const workstream: Workstream = {
		id: Number(row.id),
		name: text(row.name) ?? "",
		status: (text(row.status) as WorkstreamStatus | undefined) ?? "active",
		createdAt: storedTime(row.created_at) ?? "",
		updatedAt: storedTime(row.updated_at) ?? "",
	};
	const owner = text(row.owner);
	const next = text(row.next);
	const blockedOn = text(row.blocked_on);
	const source = text(row.source);
	if (owner) workstream.owner = owner;
	if (next) workstream.next = next;
	if (blockedOn) workstream.blockedOn = blockedOn;
	if (source) workstream.source = source;
	const trackedAt = storedTime(row.tracked_at);
	if (trackedAt) workstream.trackedAt = trackedAt;
	const reply = text(row.reply);
	const repliedAt = storedTime(row.replied_at);
	if (reply && repliedAt) {
		workstream.reply = reply;
		workstream.repliedAt = repliedAt;
	}
	const asked = text(row.asked);
	const askedAt = storedTime(row.asked_at);
	const askedDeliveredAt = storedTime(row.asked_delivered_at);
	if (asked && askedAt) {
		workstream.asked = asked;
		workstream.askedAt = askedAt;
		if (askedDeliveredAt) workstream.askedDeliveredAt = askedDeliveredAt;
	}
	return workstream;
}

function workstreamStatus(value: unknown): WorkstreamStatus | undefined {
	const status = text(value);
	return status !== undefined && WORKSTREAM_STATUSES.has(status) ? (status as WorkstreamStatus) : undefined;
}

function toWorkstreamEvent(row: Row): WorkstreamEvent {
	const event: WorkstreamEvent = {
		id: Number(row.id),
		workstream: text(row.workstream) ?? "",
		at: storedTime(row.at) ?? "",
		by: text(row.by) === "user" ? "user" : "agent",
		statusTo: workstreamStatus(row.status_to) ?? "active",
	};
	const from = workstreamStatus(row.status_from);
	if (from) event.statusFrom = from;
	// Kept as stored: "" records a cleared field.
	if (typeof row.next === "string") event.next = row.next;
	if (typeof row.blocked_on === "string") event.blockedOn = row.blocked_on;
	const reply = text(row.reply);
	if (reply) event.reply = reply;
	// Kept as stored: "" records a question taken back.
	if (typeof row.asked === "string") event.asked = row.asked;
	const role = text(row.role);
	if (role) event.role = role;
	return event;
}

/** The criteria as given, checked for shape and size. Text is not cleaned: a command must stay exact. */
function checkCriteria(criteria: readonly GoalCriterion[]): GoalCriterion[] {
	if (!Array.isArray(criteria) || criteria.length === 0) throw new DeskError("a goal needs at least one criterion");
	if (criteria.length > LIMITS.criteria) throw new DeskError(`more than ${LIMITS.criteria} criteria`);
	const ids = new Set<string>();
	return criteria.map((criterion) => {
		const { id, text: body, kind, command } = criterion ?? ({} as GoalCriterion);
		if (typeof id !== "string" || !id.trim() || id.length > LIMITS.criterionId) {
			throw new DeskError(`a criterion id must be 1 to ${LIMITS.criterionId} characters`);
		}
		if (ids.has(id)) throw new DeskError(`criterion id ${id} is given twice`);
		ids.add(id);
		if (typeof body !== "string" || !body.trim() || body.length > LIMITS.criterion) {
			throw new DeskError(`criterion ${id} must have 1 to ${LIMITS.criterion} characters of text`);
		}
		if (kind === "judgment") return { id, text: body, kind };
		if (kind !== "command") throw new DeskError(`criterion ${id} has an unknown kind`);
		if (typeof command !== "string" || !command.trim() || command.length > LIMITS.criterion) {
			throw new DeskError(`criterion ${id} must have a command of 1 to ${LIMITS.criterion} characters`);
		}
		return { id, text: body, kind, command };
	});
}

const ACCEPTED_SHAPE = 'accepted commands must be { "cwd": <path>, "commands": { <criterion id>: <command> } }';

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The accepted commands as JSON: a folder and an object of criterion id to command text, or an error. */
function checkAcceptedCommands(value: AcceptedCommands): string {
	if (!isPlainObject(value) || !isPlainObject(value.commands)) throw new DeskError(ACCEPTED_SHAPE);
	const { cwd } = value;
	if (typeof cwd !== "string" || !cwd.trim() || cwd.length > LIMITS.cwd) throw new DeskError(ACCEPTED_SHAPE);
	const entries = Object.entries(value.commands);
	if (entries.length > LIMITS.criteria) throw new DeskError(`more than ${LIMITS.criteria} accepted commands`);
	for (const [id, command] of entries) {
		if (
			!id.trim() ||
			id.length > LIMITS.criterionId ||
			typeof command !== "string" ||
			command.length > LIMITS.criterion
		) {
			throw new DeskError(ACCEPTED_SHAPE);
		}
	}
	return JSON.stringify({ cwd, commands: Object.fromEntries(entries) });
}

type VerdictRow = readonly [string, GoalVerdictValue, string, 0 | 1];

/** The verdicts of one check, checked for shape and size. */
function verdictRows(verdicts: readonly GoalVerdict[]): VerdictRow[] {
	return verdicts.map((v) => {
		if (typeof v.criterionId !== "string" || !v.criterionId || v.criterionId.length > LIMITS.criterionId) {
			throw new DeskError(`a criterion id must be 1 to ${LIMITS.criterionId} characters`);
		}
		if (!GOAL_VERDICTS.has(v.verdict)) throw new DeskError(`unknown verdict: ${v.verdict}`);
		const reason = optional(v.reason, "reason", LIMITS.verdictReason) ?? "";
		return [v.criterionId, v.verdict, reason, v.regression ? 1 : 0] as const;
	});
}

function parseCriteria(value: SQLInputValue | undefined): GoalCriterion[] {
	try {
		return checkCriteria(JSON.parse(text(value) ?? "[]") as GoalCriterion[]);
	} catch {
		// Written around the store: read as no criteria rather than fail the whole list.
		return [];
	}
}

/** The stored accepted commands. Another shape, such as the old flat object, reads as none accepted. */
function parseAcceptedCommands(value: SQLInputValue | undefined): AcceptedCommands | undefined {
	const raw = text(value);
	if (raw === undefined) return undefined;
	try {
		return JSON.parse(checkAcceptedCommands(JSON.parse(raw) as AcceptedCommands)) as AcceptedCommands;
	} catch {
		return undefined;
	}
}

function wholeNumber(value: number, field: string, min: number, max: number): number {
	if (!Number.isInteger(value) || value < min || value > max) {
		throw new DeskError(`${field} must be a whole number from ${min} to ${max}`);
	}
	return value;
}

/** Default attempts per criterion and stale checks of a goal. */
const DEFAULT_GOAL_LIMIT = 2;

function costLimit(value: number | undefined): number | null {
	if (value === undefined) return null;
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > LIMITS.maxCostUsd) {
		throw new DeskError(`maxCostUsd must be a number above 0, at most ${LIMITS.maxCostUsd}`);
	}
	return value;
}

/** The attempt counts as JSON: criterion id to a whole number, or an error. */
function checkAttempts(value: Record<string, number>): string {
	if (!isPlainObject(value)) throw new DeskError("attempts must be an object of criterion id to a count");
	const entries = Object.entries(value);
	if (entries.length > LIMITS.criteria) throw new DeskError(`more than ${LIMITS.criteria} attempt counts`);
	for (const [id, count] of entries) {
		if (!id.trim() || id.length > LIMITS.criterionId) {
			throw new DeskError(`a criterion id must be 1 to ${LIMITS.criterionId} characters`);
		}
		wholeNumber(count, "an attempt count", 0, LIMITS.maxAttempts);
	}
	return JSON.stringify(Object.fromEntries(entries));
}

/** The failed criterion ids as JSON, or an error. */
function checkFailedIds(value: string[]): string {
	if (!Array.isArray(value) || value.length > LIMITS.criteria) {
		throw new DeskError(`lastFailed must be at most ${LIMITS.criteria} criterion ids`);
	}
	for (const id of value) {
		if (typeof id !== "string" || !id.trim() || id.length > LIMITS.criterionId) {
			throw new DeskError(`a criterion id must be 1 to ${LIMITS.criterionId} characters`);
		}
	}
	return JSON.stringify(value);
}

/** The stored attempt counts; another shape reads as none. */
function parseAttempts(value: SQLInputValue | undefined): Record<string, number> {
	try {
		return JSON.parse(checkAttempts(JSON.parse(text(value) ?? "{}") as Record<string, number>)) as Record<
			string,
			number
		>;
	} catch {
		return {};
	}
}

/** The stored failed ids; absent or another shape reads as none known. */
function parseFailedIds(value: SQLInputValue | undefined): string[] | undefined {
	const raw = text(value);
	if (raw === undefined) return undefined;
	try {
		return JSON.parse(checkFailedIds(JSON.parse(raw) as string[])) as string[];
	} catch {
		return undefined;
	}
}

/** A stored whole number in `[min, max]`, else `fallback`. */
function storedWhole(value: SQLInputValue | undefined, min: number, max: number, fallback: number): number {
	const n = Number(value);
	return value !== null && value !== undefined && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function toGoal(row: Row): Goal {
	const status = text(row.status);
	const goal: Goal = {
		id: Number(row.id),
		workstream: text(row.workstream) ?? "",
		title: text(row.title) ?? "",
		criteria: parseCriteria(row.criteria),
		status: status !== undefined && GOAL_STATUSES.has(status) ? (status as GoalStatus) : "cleared",
		ownerSession: text(row.owner_session) ?? "",
		maxTurns: Number(row.max_turns ?? 0),
		continuations: Number(row.continuations ?? 0),
		costUsed: Number(row.cost_used ?? 0),
		maxAttempts: storedWhole(row.max_attempts, 1, LIMITS.maxAttempts, DEFAULT_GOAL_LIMIT),
		maxStaleRuns: storedWhole(row.max_stale, 1, LIMITS.maxStaleRuns, DEFAULT_GOAL_LIMIT),
		attempts: parseAttempts(row.attempts),
		staleRuns: storedWhole(row.stale_runs, 0, LIMITS.maxStaleRuns, 0),
		stopOnRegression: Number(row.stop_on_regression ?? 1) !== 0,
		createdAt: storedTime(row.created_at) ?? "",
		updatedAt: storedTime(row.updated_at) ?? "",
	};
	const maxCost = Number(row.max_cost);
	if (row.max_cost !== null && row.max_cost !== undefined && Number.isFinite(maxCost) && maxCost > 0) {
		goal.maxCostUsd = maxCost;
	}
	const lastFailed = parseFailedIds(row.last_failed);
	if (lastFailed) goal.lastFailed = lastFailed;
	const costCheckedAt = storedTime(row.cost_checked_at);
	if (costCheckedAt) goal.costCheckedAt = costCheckedAt;
	const judgeModel = text(row.judge_model);
	if (judgeModel) goal.judgeModel = judgeModel;
	if (typeof row.decision_id === "number" || typeof row.decision_id === "bigint") {
		goal.decisionId = Number(row.decision_id);
	}
	const blockedReason = text(row.blocked_reason);
	if (blockedReason) goal.blockedReason = blockedReason;
	const accepted = parseAcceptedCommands(row.accepted_commands);
	if (accepted) goal.acceptedCommands = accepted;
	return goal;
}

function toGoalVerdict(row: Row): GoalVerdictRecord {
	const verdict = text(row.verdict);
	const record: GoalVerdictRecord = {
		goalId: Number(row.goal_id),
		checkNo: Number(row.check_no),
		criterionId: text(row.criterion_id) ?? "",
		verdict: verdict !== undefined && GOAL_VERDICTS.has(verdict) ? (verdict as GoalVerdictValue) : "unknown",
		reason: text(row.reason) ?? "",
		at: storedTime(row.at) ?? "",
	};
	if (Number(row.regression) === 1) record.regression = true;
	return record;
}

function sessionStatus(value: string | undefined): SessionStatus {
	return value !== undefined && SESSION_STATUSES.has(value) ? (value as SessionStatus) : "idle";
}

function toSession(row: Row): DeskSession {
	const session: DeskSession = {
		id: text(row.id) ?? "",
		// The role lands in terminal titles and the footer; one written around the store is replaced.
		role: ROLE_PATTERN.test(text(row.role) ?? "") ? (text(row.role) ?? "") : "unknown",
		status: sessionStatus(text(row.status)),
		startedAt: storedTime(row.started_at) ?? "",
		heartbeatAt: storedTime(row.heartbeat_at) ?? "",
	};
	const cwd = text(row.cwd);
	if (cwd) session.cwd = cwd;
	if (typeof row.pid === "number" || typeof row.pid === "bigint") session.pid = Number(row.pid);
	return session;
}

function checkRole(role: string): string {
	const value = role.trim();
	if (!ROLE_PATTERN.test(value)) {
		throw new DeskError(`role must be 1-32 letters, digits, ".", "_" or "-", starting with a letter or digit`);
	}
	return value;
}

/**
 * An open desk. Methods are synchronous (node:sqlite is), validate their input and
 * throw `DeskError` on bad input or a missing record. Call `close()` when done.
 */
export class DeskStore {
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

	/** The store's clock. */
	now(): Date {
		return this.clock();
	}

	private stamp(): string {
		return this.clock().toISOString();
	}

	// -- decisions ------------------------------------------------------------

	addDecision(input: NewDecision): Decision {
		const at = this.stamp();
		const dueAt = isoDate(input.dueAt, "dueAt");
		const source = required(input.source, "source", LIMITS.source);
		const count = (sql: string, ...args: SQLInputValue[]): number =>
			Number((this.db.prepare(sql).get(...args) as Row | undefined)?.n ?? 0);
		// The caps are read and the row inserted in one write transaction, so two
		// processes cannot both see room for the last decision and both add one.
		this.db.exec("BEGIN IMMEDIATE");
		let id: number;
		try {
			id = this.insertDecisionWithinCaps(input, at, dueAt, source, count);
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
		return this.getDecision(id);
	}

	private insertDecisionWithinCaps(
		input: NewDecision,
		at: string,
		dueAt: string | null,
		source: string,
		count: (sql: string, ...args: SQLInputValue[]) => number,
	): number {
		if (
			count("SELECT COUNT(*) AS n FROM decisions WHERE status = 'open' AND source = ?", source) >=
			OPEN_LIMITS.perSource
		) {
			throw new DeskError(
				`this source already has ${OPEN_LIMITS.perSource} open decisions; wait for answers or withdraw some first`,
			);
		}
		if (count("SELECT COUNT(*) AS n FROM decisions WHERE status = 'open'") >= OPEN_LIMITS.total) {
			throw new DeskError(
				`the desk already has ${OPEN_LIMITS.total} open decisions; ask the user to clear some first`,
			);
		}
		const options = cleanOptions(input.options);
		// Matched after cleaning, so a dropped duplicate cannot shift the index.
		const recommended =
			input.recommended === undefined
				? undefined
				: options.indexOf(required(input.recommended, "recommended", LIMITS.option));
		if (recommended === -1) throw new DeskError("recommended must be one of the options");
		const result = this.db
			.prepare(
				`INSERT INTO decisions (question, options, source, requester, context, due_at, workstream, recommended, dialog_call, dialog_index, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				required(input.question, "question", LIMITS.question),
				JSON.stringify(options),
				source,
				optional(input.requester, "requester", LIMITS.requester),
				optional(input.context, "context", LIMITS.context),
				dueAt,
				optional(input.workstream, "workstream", LIMITS.name),
				recommended ?? null,
				input.dialog ? required(input.dialog.call, "dialog call", LIMITS.source) : null,
				input.dialog ? dialogIndex(input.dialog.index) : null,
				at,
				at,
			);
		return Number(result.lastInsertRowid);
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

	/**
	 * Record the answer to an open decision. A decided or withdrawn one is not
	 * changed, also when another process resolved it a moment ago: the update only
	 * matches an open row, and no match is an error. An agent's answer counts as
	 * delivered at once: the asking agent wrote it, so it knows.
	 */
	answerDecision(id: number, answer: string, answeredBy: AnsweredBy): Decision {
		const value = required(answer, "answer", LIMITS.answer);
		const at = this.stamp();
		const changed = this.db
			.prepare(
				"UPDATE decisions SET status = 'decided', answer = ?, answered_by = ?, updated_at = ?, delivered_at = ? WHERE id = ? AND status = 'open'",
			)
			.run(value, answeredBy, at, answeredBy === "agent" ? at : null, id).changes;
		if (Number(changed) === 0) this.refuseResolved(id);
		return this.getDecision(id);
	}

	/** Withdraw an open decision that no longer needs an answer, recording who withdrew it. Same rules as `answerDecision`. */
	withdrawDecision(id: number, withdrawnBy: WithdrawnBy): Decision {
		const at = this.stamp();
		const changed = this.db
			.prepare(
				"UPDATE decisions SET status = 'withdrawn', withdrawn_by = ?, updated_at = ?, delivered_at = ? WHERE id = ? AND status = 'open'",
			)
			.run(withdrawnBy, at, withdrawnBy === "agent" ? at : null, id).changes;
		if (Number(changed) === 0) this.refuseResolved(id);
		return this.getDecision(id);
	}

	/**
	 * Take back the user's answer or withdrawal while `isUndoable` holds: the
	 * decision is open again, as it was. The update re-checks the conditions, so
	 * a delivery that won the race leaves the answer in place and is an error.
	 */
	reopenDecision(id: number): Decision {
		const current = this.getDecision(id);
		const now = this.clock();
		if (!isUndoable(current, now)) {
			throw new DeskError(
				current.status === "open" ? `decision #${id} is open` : `decision #${id} can no longer be undone`,
			);
		}
		const since = new Date(now.getTime() - UNDO_MS).toISOString();
		const changed = this.db
			.prepare(
				"UPDATE decisions SET status = 'open', answer = NULL, answered_by = NULL, withdrawn_by = NULL, updated_at = ? WHERE id = ? AND status != 'open' AND delivered_at IS NULL AND (answered_by = 'user' OR withdrawn_by = 'user') AND updated_at > ?",
			)
			.run(now.toISOString(), id, since).changes;
		if (Number(changed) === 0) throw new DeskError(`decision #${id} can no longer be undone`);
		return this.getDecision(id);
	}

	/**
	 * The user's question back to the asking session about an open decision. It
	 * replaces an earlier one, and waits until the asker revises the decision.
	 */
	askBack(id: number, question: string): Decision {
		const value = required(question, "question", LIMITS.answer);
		const changed = this.db
			.prepare(
				"UPDATE decisions SET asked_back = ?, asked_back_at = ?, asked_back_delivered_at = NULL WHERE id = ? AND status = 'open'",
			)
			.run(value, this.stamp(), id).changes;
		if (Number(changed) === 0) this.refuseResolved(id);
		return this.getDecision(id);
	}

	/** Open decisions from `source` with a question back that the asking session has not got yet. */
	listAskedBack(source: string): Decision[] {
		const rows = this.db
			.prepare(
				"SELECT * FROM decisions WHERE source = ? AND status = 'open' AND asked_back IS NOT NULL AND asked_back_delivered_at IS NULL ORDER BY id",
			)
			.all(source);
		return (rows as Row[]).map(toDecision);
	}

	/** Record that the asking session got the question asked at `at`; a newer question stays undelivered. */
	markAskedBackDelivered(id: number, at: string): void {
		this.db
			.prepare(
				"UPDATE decisions SET asked_back_delivered_at = ? WHERE id = ? AND asked_back_at = ? AND asked_back_delivered_at IS NULL",
			)
			.run(this.stamp(), id, at);
	}

	/**
	 * The asker's revision of an open decision, usually after a question back:
	 * a question back the asker got is cleared (one not delivered yet stays, so
	 * it still reaches the asker), and `revised_at` tells the user something
	 * changed. A recommendation not among the options left is dropped. Read and
	 * written in one write transaction, so a concurrent change is not lost.
	 */
	reviseDecision(id: number, patch: DecisionRevision): Decision {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			this.writeRevision(id, patch);
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
		return this.getDecision(id);
	}

	private writeRevision(id: number, patch: DecisionRevision): void {
		const current = this.getDecision(id);
		if (current.status !== "open") this.refuseResolved(id);
		const question =
			patch.question === undefined ? current.question : required(patch.question, "question", LIMITS.question);
		const context =
			patch.context === undefined ? current.context : optional(patch.context, "context", LIMITS.context);
		const options = patch.options === undefined ? current.options : cleanOptions(patch.options);
		let recommended: number | null;
		if (patch.recommended === "") recommended = null;
		else if (patch.recommended !== undefined) {
			recommended = options.indexOf(required(patch.recommended, "recommended", LIMITS.option));
			if (recommended === -1) throw new DeskError("recommended must be one of the options");
		} else {
			const kept =
				current.recommended === undefined ? -1 : options.indexOf(current.options[current.recommended] ?? "");
			recommended = kept === -1 ? null : kept;
		}
		const delivered = current.askedBackDeliveredAt !== undefined;
		const stored = this.db.prepare("SELECT revision_note FROM decisions WHERE id = ?").get(id) as Row | undefined;
		const note = JSON.stringify(
			mergeRevisionLog(readRevisionLog(stored?.revision_note), current, {
				question,
				context: context ?? undefined,
				options,
			}),
		);
		const changed = this.db
			.prepare(
				`UPDATE decisions SET question = ?, context = ?, options = ?, recommended = ?, revised_at = ?, revision_note = ?,
				 asked_back = CASE WHEN ? THEN NULL ELSE asked_back END,
				 asked_back_at = CASE WHEN ? THEN NULL ELSE asked_back_at END,
				 asked_back_delivered_at = CASE WHEN ? THEN NULL ELSE asked_back_delivered_at END
				 WHERE id = ? AND status = 'open'`,
			)
			.run(
				question,
				context ?? null,
				JSON.stringify(options),
				recommended,
				this.stamp(),
				note,
				Number(delivered),
				Number(delivered),
				Number(delivered),
				id,
			).changes;
		if (Number(changed) === 0) this.refuseResolved(id);
	}

	/**
	 * Put an open decision off until `until` (a stored time), or bring it back
	 * with `undefined`. Only the footer and the order change: it stays open, and
	 * the user can still answer it.
	 */
	snoozeDecision(id: number, until: string | undefined): Decision {
		if (until !== undefined && !isStoredTime(until)) throw new DeskError("snooze time must be an ISO-8601 UTC time");
		const changed = this.db
			.prepare("UPDATE decisions SET snoozed_until = ? WHERE id = ? AND status = 'open'")
			.run(until ?? null, id).changes;
		if (Number(changed) === 0) this.refuseResolved(id);
		return this.getDecision(id);
	}

	/** Decisions resolved at or after `since` (ISO-8601), newest first; at most `limit`. */
	listResolvedSince(since: string, limit = 100): Decision[] {
		const rows = this.db
			.prepare(
				"SELECT * FROM decisions WHERE status != 'open' AND updated_at >= ? ORDER BY updated_at DESC, id DESC LIMIT ?",
			)
			.all(since, limit);
		return (rows as Row[]).map(toDecision);
	}

	/** Resolved decisions from `source` whose asking session has not got the news yet, oldest first. */
	listUndelivered(source: string): Decision[] {
		const rows = this.db
			.prepare("SELECT * FROM decisions WHERE source = ? AND status != 'open' AND delivered_at IS NULL ORDER BY id")
			.all(source);
		return (rows as Row[]).map(toDecision);
	}

	/** The copies of the questions of `source`'s dialog `call`, in question order. */
	listDialogDecisions(source: string, call: string): Decision[] {
		const rows = this.db
			.prepare("SELECT * FROM decisions WHERE source = ? AND dialog_call = ? ORDER BY dialog_index, id")
			.all(source, call) as Row[];
		return rows.map(toDecision);
	}

	/**
	 * Delete the copies of `source`'s dialog `call` whose answer the dialog did
	 * not get: the dialog closed in its session, so they need no triage.
	 * Delivered ones stay: the dialog was answered from them.
	 */
	dropDialogDecisions(source: string, call: string): number {
		return Number(
			this.db
				.prepare("DELETE FROM decisions WHERE source = ? AND dialog_call = ? AND delivered_at IS NULL")
				.run(source, call).changes,
		);
	}

	/** Record that the asking session got the news on these resolved decisions. */
	markDelivered(ids: readonly number[]): void {
		const statement = this.db.prepare(
			"UPDATE decisions SET delivered_at = ? WHERE id = ? AND status != 'open' AND delivered_at IS NULL",
		);
		const at = this.stamp();
		for (const id of ids) statement.run(at, id);
	}

	/**
	 * Delete decided and withdrawn decisions, done workstreams, and achieved,
	 * cleared and exhausted goals, that have not changed for `days` days. Open
	 * decisions, live workstreams, and active and blocked goals are never deleted. `secure_delete` (set on open) overwrites the freed pages; a
	 * checkpoint then empties the WAL, which would still hold copies. A busy WAL
	 * keeps them until a later checkpoint.
	 */
	prune(days: number = RETENTION_DAYS): PruneResult {
		if (!Number.isInteger(days) || days < 1 || days > 3650)
			throw new DeskError("days must be a whole number from 1 to 3650");
		const cutoff = new Date(this.now().getTime() - days * DAY_MS).toISOString();
		const decisions = Number(
			this.db
				.prepare(
					`DELETE FROM decisions WHERE status != 'open' AND updated_at < ? AND id NOT IN (SELECT decision_id FROM goals WHERE decision_id IS NOT NULL AND status IN ${OPEN_GOAL_STATUSES})`,
				)
				.run(cutoff).changes,
		);
		const workstreams = Number(
			this.db.prepare("DELETE FROM workstreams WHERE status = 'done' AND updated_at < ?").run(cutoff).changes,
		);
		const events = Number(this.db.prepare("DELETE FROM workstream_events WHERE at < ?").run(cutoff).changes);
		// Verdicts first, then their goals: no verdict outlives its goal.
		this.db
			.prepare(
				"DELETE FROM goal_verdicts WHERE goal_id IN (SELECT id FROM goals WHERE status IN ('achieved', 'cleared', 'exhausted') AND updated_at < ?)",
			)
			.run(cutoff);
		const goals = Number(
			this.db
				.prepare("DELETE FROM goals WHERE status IN ('achieved', 'cleared', 'exhausted') AND updated_at < ?")
				.run(cutoff).changes,
		);
		if (decisions + workstreams + events + goals > 0) this.conn.checkpoint();
		return { decisions, workstreams, events, goals };
	}

	/** Set the mark `name` to now; returns the time set. */
	setMark(name: DeskMark): string {
		if (!DESK_MARKS.has(name)) throw new DeskError(`unknown mark: ${name}`);
		const at = this.stamp();
		this.db
			.prepare("INSERT INTO marks (name, at) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET at = excluded.at")
			.run(name, at);
		return at;
	}

	/** When the mark `name` was last set, if ever. */
	getMark(name: DeskMark): string | undefined {
		const row = this.db.prepare("SELECT at FROM marks WHERE name = ?").get(name) as Row | undefined;
		return row ? storedTime(row.at) : undefined;
	}

	clearMark(name: DeskMark): void {
		if (!DESK_MARKS.has(name)) throw new DeskError(`unknown mark: ${name}`);
		this.db.prepare("DELETE FROM marks WHERE name = ?").run(name);
	}

	/**
	 * Claim the bell for decisions created up to `upTo`: true for the one process
	 * whose claim moves the `bell` mark forward, so every session sees the
	 * decision but one rings for it.
	 */
	claimBell(upTo: string): boolean {
		if (!isStoredTime(upTo)) throw new DeskError("bell time must be an ISO-8601 UTC time");
		// A stored value of another shape (written around the store) is replaced, not
		// compared: as text it could sort after every real time and silence the bell.
		const changed = this.db
			.prepare(
				`INSERT INTO marks (name, at) VALUES ('bell', ?) ON CONFLICT(name) DO UPDATE SET at = excluded.at
				 WHERE marks.at < excluded.at OR marks.at NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'`,
			)
			.run(upTo).changes;
		return Number(changed) > 0;
	}

	/** Throw the error for a decision that is missing or no longer open. */
	private refuseResolved(id: number): never {
		const current = this.getDecision(id);
		throw new DeskError(`decision #${id} is ${current.status}, not open`);
	}

	// -- workstreams ----------------------------------------------------------

	/**
	 * Create the workstream `name`, or update it; names match case-insensitively.
	 * An agent's write records its session as the workstream's `source`; every
	 * change that sets something is logged (`listWorkstreamEvents`).
	 */
	upsertWorkstream(name: string, patch: WorkstreamPatch = {}, writer: WorkstreamWriter = { by: "agent" }): Workstream {
		if (patch.reply !== undefined) {
			if (writer.by !== "agent") throw new DeskError("only an agent replies");
			// Without a session id (a host that gives none) nobody can be said to have replied.
			if (writer.source === undefined) throw new DeskError("reply needs a Pi session");
		}
		const reply = patch.reply === undefined ? undefined : required(patch.reply, "reply", LIMITS.reply);
		// One write transaction: the row read as `before`, the update and its log entry agree.
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const prior = this.db.prepare("SELECT source FROM workstreams WHERE name = ?").get(name.trim()) as
				| Row
				| undefined;
			const { written: first, eventId } = this.writeWorkstream(name, patch, writer);
			let written = first;
			let answered = false;
			const tracker = writer.by === "agent" ? writer.source : undefined;
			if (tracker !== undefined && text(prior?.source) !== tracker) {
				// A session that takes it on sees it as it is now: the user's earlier edits are not
				// news to it. A question the earlier session got but did not answer goes to it again.
				this.db
					.prepare(
						"UPDATE workstreams SET edits_delivered_id = (SELECT MAX(id) FROM workstream_events WHERE workstream = ? COLLATE NOCASE), asked_delivered_at = NULL WHERE id = ?",
					)
					.run(written.name, written.id);
				written = this.getWorkstream(written.name);
			} else if (tracker !== undefined && written.askedDeliveredAt !== undefined) {
				// The tracking session's own track after it got the user's question is its reply;
				// another session's track is not.
				this.clearWorkstreamAsk(written.id);
				written = this.getWorkstream(written.name);
				answered = true;
			}
			// The same reply again (an agent repeating its track) is not a new reply,
			// unless it answers the question this track just cleared.
			if (reply !== undefined && (reply !== written.reply || answered)) {
				const at = this.stamp();
				this.db
					.prepare("UPDATE workstreams SET reply = ?, replied_at = ?, updated_at = ? WHERE id = ?")
					.run(reply, at, at, written.id);
				// One line for one track: the reply joins the change this write just logged.
				if (eventId !== undefined) {
					this.db.prepare("UPDATE workstream_events SET reply = ? WHERE id = ?").run(reply, eventId);
				} else {
					this.logWorkstream({
						name: written.name,
						at,
						by: "agent",
						source: written.source,
						from: written.status,
						to: written.status,
						reply,
					});
				}
				written = this.getWorkstream(written.name);
			}
			this.db.exec("COMMIT");
			return written;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	/** The workstream as written, and the change-log row this write added, if it added one. */
	private writeWorkstream(
		name: string,
		patch: WorkstreamPatch,
		writer: WorkstreamWriter,
	): { written: Workstream; eventId?: number } {
		const key = required(name, "name", LIMITS.name);
		if (patch.status !== undefined && !WORKSTREAM_STATUSES.has(patch.status)) {
			throw new DeskError(`unknown workstream status: ${patch.status}`);
		}
		const owner = patch.owner === undefined ? undefined : optional(patch.owner, "owner", LIMITS.owner);
		const next = patch.next === undefined ? undefined : optional(patch.next, "next", LIMITS.next);
		const blockedOn =
			patch.blockedOn === undefined ? undefined : optional(patch.blockedOn, "blockedOn", LIMITS.blockedOn);
		const source =
			writer.by === "agent" && writer.source !== undefined
				? required(writer.source, "source", LIMITS.source)
				: undefined;
		const at = this.stamp();
		// INSERT OR IGNORE, not SELECT-then-INSERT: two processes creating the same
		// name at once must not hit the UNIQUE constraint. The loser updates instead.
		const inserted = this.db
			.prepare(
				"INSERT OR IGNORE INTO workstreams (name, owner, status, next, blocked_on, source, tracked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
			)
			.run(
				key,
				owner ?? null,
				patch.status ?? "active",
				next ?? null,
				blockedOn ?? null,
				source ?? null,
				source !== undefined ? at : null,
				at,
				at,
			).changes;
		if (Number(inserted) === 1) {
			const created = this.getWorkstream(key);
			const eventId = this.logWorkstream({
				name: created.name,
				at,
				by: writer.by,
				source,
				to: created.status,
				next: next ?? undefined,
				blockedOn: blockedOn ?? undefined,
			});
			return { written: created, eventId };
		}
		const existing = this.db.prepare("SELECT * FROM workstreams WHERE name = ?").get(key) as Row | undefined;
		if (!existing) throw new DeskError(`workstream "${key}" not found`);
		const before = toWorkstream(existing);
		const sets: string[] = [];
		const values: SQLInputValue[] = [];
		const set = (column: string, value: SQLInputValue): void => {
			sets.push(`${column} = ?`);
			values.push(value);
		};
		// Only what differs: writing a value it already has does not count as an update.
		if (owner !== undefined && (owner ?? null) !== (text(existing.owner) ?? null)) set("owner", owner);
		if (patch.status !== undefined && patch.status !== before.status) set("status", patch.status);
		if (next !== undefined && (next ?? null) !== (text(existing.next) ?? null)) set("next", next);
		if (blockedOn !== undefined && (blockedOn ?? null) !== (text(existing.blocked_on) ?? null))
			set("blocked_on", blockedOn);
		if (sets.length === 0) {
			// A track with nothing new still says which session works on it, and that it is not stale.
			if (source !== undefined) {
				this.db
					.prepare("UPDATE workstreams SET source = ?, tracked_at = ? WHERE id = ?")
					.run(source, at, before.id);
				return { written: this.getWorkstream(key) };
			}
			return { written: before };
		}
		if (source !== undefined) {
			set("source", source);
			set("tracked_at", at);
		}
		set("updated_at", at);
		// Column names come from the fixed list above, never from input.
		this.db.prepare(`UPDATE workstreams SET ${sets.join(", ")} WHERE id = ?`).run(...values, before.id);
		const after = this.getWorkstream(key);
		// Logged only when something the user reads changed.
		const nextChanged = next !== undefined && (next ?? "") !== (before.next ?? "");
		const blockedChanged = blockedOn !== undefined && (blockedOn ?? "") !== (before.blockedOn ?? "");
		if (after.status !== before.status || nextChanged || blockedChanged) {
			const eventId = this.logWorkstream({
				name: after.name,
				at,
				by: writer.by,
				source,
				from: before.status,
				to: after.status,
				next: nextChanged ? (next ?? "") : undefined,
				blockedOn: blockedChanged ? (blockedOn ?? "") : undefined,
			});
			return { written: after, eventId };
		}
		return { written: after };
	}

	/** One change-log row: `from` is undefined when the change created it; "" records a cleared field. */
	private logWorkstream(e: {
		name: string;
		at: string;
		by: "agent" | "user";
		from?: WorkstreamStatus;
		to: WorkstreamStatus;
		next?: string;
		blockedOn?: string;
		reply?: string;
		asked?: string;
		/** An agent's session, for its role. */
		source?: string;
	}): number {
		const role = e.source !== undefined ? this.sessionForSource(e.source)?.role : undefined;
		const result = this.db
			.prepare(
				"INSERT INTO workstream_events (workstream, at, by, status_from, status_to, next, blocked_on, reply, asked, role) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			)
			.run(
				e.name,
				e.at,
				e.by,
				e.from ?? null,
				e.to,
				e.next ?? null,
				e.blockedOn ?? null,
				e.reply ?? null,
				e.asked ?? null,
				role ?? null,
			);
		return Number(result.lastInsertRowid);
	}

	/**
	 * The workstream `source` tracked last, by `tracked_at`, unless it is done:
	 * the one an unnamed decision of that session belongs to.
	 */
	trackedBy(source: string): Workstream | undefined {
		const row = this.db
			.prepare(
				"SELECT * FROM workstreams WHERE source = ? AND tracked_at IS NOT NULL ORDER BY tracked_at DESC, id DESC LIMIT 1",
			)
			.get(source) as Row | undefined;
		const w = row ? toWorkstream(row) : undefined;
		return w && w.status !== "done" ? w : undefined;
	}

	/**
	 * The user asks the session that tracks workstream `name` a question; it
	 * replaces an earlier one and resets its delivery. Refused when no Pi session
	 * tracks it.
	 */
	askWorkstream(name: string, question: string): Workstream {
		const body = required(question, "question", LIMITS.question);
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const current = this.getWorkstream(name);
			if (!current.source?.startsWith("pi:"))
				throw new DeskError(`no Pi session tracks workstream "${current.name}"`);
			const at = this.stamp();
			this.db
				.prepare("UPDATE workstreams SET asked = ?, asked_at = ?, asked_delivered_at = NULL WHERE id = ?")
				.run(body, at, current.id);
			// In the log, not as an edit: the question itself reaches the session through `asked`.
			this.logWorkstream({
				name: current.name,
				at,
				by: "user",
				from: current.status,
				to: current.status,
				asked: body,
			});
			this.db.exec("COMMIT");
			return this.getWorkstream(current.name);
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	private clearWorkstreamAsk(id: number): void {
		this.db
			.prepare("UPDATE workstreams SET asked = NULL, asked_at = NULL, asked_delivered_at = NULL WHERE id = ?")
			.run(id);
	}

	/** The user takes back their question, as when no session is left to answer it. */
	withdrawWorkstreamAsk(name: string): Workstream {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const current = this.getWorkstream(name);
			this.clearWorkstreamAsk(current.id);
			// So the log does not keep a question that no one answers.
			if (current.asked !== undefined) {
				this.logWorkstream({
					name: current.name,
					at: this.stamp(),
					by: "user",
					from: current.status,
					to: current.status,
					asked: "",
				});
			}
			this.db.exec("COMMIT");
			return this.getWorkstream(current.name);
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	/** Record that the tracking session got the question asked at `at` (a newer one is untouched). */
	markWorkstreamAskDelivered(name: string, at: string): void {
		this.db
			.prepare(
				"UPDATE workstreams SET asked_delivered_at = ? WHERE name = ? AND asked_at = ? AND asked_delivered_at IS NULL",
			)
			.run(this.stamp(), name.trim(), at);
	}

	/**
	 * What the session `source` has not been told about the workstreams it
	 * tracks: the user's questions, and the user's own edits (oldest first).
	 */
	workstreamNews(source: string): WorkstreamNews[] {
		const rows = this.db.prepare("SELECT * FROM workstreams WHERE source = ? ORDER BY id").all(source) as Row[];
		const news: WorkstreamNews[] = [];
		for (const row of rows) {
			const workstream = toWorkstream(row);
			const after = Number(row.edits_delivered_id ?? 0);
			const edits = (
				this.db
					.prepare(
						"SELECT * FROM workstream_events WHERE workstream = ? COLLATE NOCASE AND by = 'user' AND asked IS NULL AND id > ? ORDER BY id LIMIT 20",
					)
					.all(workstream.name, after) as Row[]
			).map(toWorkstreamEvent);
			const asked = workstream.asked !== undefined && workstream.askedDeliveredAt === undefined;
			if (asked || edits.length > 0) news.push({ workstream, edits, asked });
		}
		return news;
	}

	/** Record that the tracking session was told of the user's edits up to event `upTo`. */
	markEditsDelivered(name: string, upTo: number): void {
		this.db
			.prepare(
				"UPDATE workstreams SET edits_delivered_id = ? WHERE name = ? AND (edits_delivered_id IS NULL OR edits_delivered_id < ?)",
			)
			.run(upTo, name.trim(), upTo);
	}

	/**
	 * The workstreams that are done and were moved to done at or after `since`, newest first:
	 * from the change log, since a later reply or edit moves `updated_at` but not the done time.
	 */
	listDoneSince(since: string): Workstream[] {
		const rows = this.db
			.prepare(
				`SELECT w.* FROM workstreams w WHERE w.status = 'done' AND EXISTS (
				 SELECT 1 FROM workstream_events e WHERE e.workstream = w.name AND e.at >= ?
				 AND e.status_to = 'done' AND (e.status_from IS NULL OR e.status_from != 'done'))
				 ORDER BY w.updated_at DESC, w.id DESC`,
			)
			.all(since);
		return (rows as Row[]).map(toWorkstream);
	}

	/** How many workstream changes there are at or after `since`. */
	countWorkstreamEvents(since: string): number {
		const row = this.db.prepare("SELECT COUNT(*) AS n FROM workstream_events WHERE at >= ?").get(since) as Row;
		return Number(row.n);
	}

	/** Workstream changes at or after `since` (ISO-8601), oldest first; at most `limit`, the newest kept. */
	listWorkstreamEvents(since: string, limit = 50): WorkstreamEvent[] {
		const rows = this.db
			.prepare(
				"SELECT * FROM (SELECT * FROM workstream_events WHERE at >= ? ORDER BY at DESC, id DESC LIMIT ?) ORDER BY at, id",
			)
			.all(since, limit) as Row[];
		return rows.map(toWorkstreamEvent);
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

	// -- goals ------------------------------------------------------------------

	/**
	 * Create a goal on `workstream`. A workstream has at most one open goal, so an
	 * open goal it had before is cleared in the same write transaction. That goal
	 * must belong to the same owner: an open goal of another session is never
	 * cleared here, and `GoalOwnedError` is thrown.
	 */
	createGoal(input: NewGoal): Goal {
		const workstream = required(input.workstream, "workstream", LIMITS.name);
		const title = required(input.title, "title", LIMITS.goalTitle);
		const criteria = JSON.stringify(checkCriteria(input.criteria));
		const owner = required(input.ownerSession, "owner session", LIMITS.source);
		const maxTurns = wholeNumber(input.maxTurns, "maxTurns", 1, LIMITS.maxTurns);
		const maxAttempts = wholeNumber(input.maxAttempts ?? DEFAULT_GOAL_LIMIT, "maxAttempts", 1, LIMITS.maxAttempts);
		const maxStale = wholeNumber(input.maxStaleRuns ?? DEFAULT_GOAL_LIMIT, "maxStaleRuns", 1, LIMITS.maxStaleRuns);
		const maxCost = costLimit(input.maxCostUsd);
		const judgeModel = optional(input.judgeModel, "judgeModel", LIMITS.judgeModel);
		const stopOnRegression = input.stopOnRegression === false ? 0 : 1;
		const at = this.stamp();
		this.db.exec("BEGIN IMMEDIATE");
		let id: number;
		try {
			const open = this.db
				.prepare(`SELECT owner_session, status FROM goals WHERE workstream = ? AND status IN ${OPEN_GOAL_STATUSES}`)
				.get(workstream) as Row | undefined;
			if (open && text(open.owner_session) !== owner) {
				throw new GoalOwnedError(workstream, text(open.status) as GoalStatus);
			}
			// The desk decision of a goal that is cleared here waits on nothing: withdraw it as the
			// agent, or mark a resolved one delivered, so no watcher sends it.
			const held = this.db
				.prepare(
					`SELECT decision_id FROM goals WHERE workstream = ? AND status IN ${OPEN_GOAL_STATUSES} AND decision_id IS NOT NULL`,
				)
				.all(workstream) as Row[];
			for (const row of held) {
				const decisionId = Number(row.decision_id);
				this.db
					.prepare(
						"UPDATE decisions SET status = 'withdrawn', withdrawn_by = 'agent', updated_at = ?, delivered_at = ? WHERE id = ? AND status = 'open'",
					)
					.run(at, at, decisionId);
				this.db
					.prepare(
						"UPDATE decisions SET delivered_at = ? WHERE id = ? AND status != 'open' AND delivered_at IS NULL",
					)
					.run(at, decisionId);
			}
			this.db
				.prepare(
					`UPDATE goals SET status = 'cleared', updated_at = ? WHERE workstream = ? AND status IN ${OPEN_GOAL_STATUSES}`,
				)
				.run(at, workstream);
			const result = this.db
				.prepare(
					`INSERT INTO goals (workstream, title, criteria, status, owner_session, max_turns, max_attempts, max_stale, max_cost, judge_model, stop_on_regression, created_at, updated_at)
					 VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					workstream,
					title,
					criteria,
					owner,
					maxTurns,
					maxAttempts,
					maxStale,
					maxCost,
					judgeModel,
					stopOnRegression,
					at,
					at,
				);
			id = Number(result.lastInsertRowid);
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
		return this.getGoal(id);
	}

	getGoal(id: number): Goal {
		const row = this.db.prepare("SELECT * FROM goals WHERE id = ?").get(id) as Row | undefined;
		if (!row) throw new DeskError(`goal #${id} not found`);
		return toGoal(row);
	}

	/** The goals that `ownerSession` runs, with one of `statuses`, most recently updated first. */
	listGoalsByOwner(ownerSession: string, statuses: readonly GoalStatus[]): Goal[] {
		for (const status of statuses) {
			if (!GOAL_STATUSES.has(status)) throw new DeskError(`unknown goal status: ${status}`);
		}
		if (statuses.length === 0) return [];
		const marks = statuses.map(() => "?").join(", ");
		const rows = this.db
			.prepare(
				`SELECT * FROM goals WHERE owner_session = ? AND status IN (${marks}) ORDER BY updated_at DESC, id DESC`,
			)
			.all(ownerSession, ...statuses);
		return (rows as Row[]).map(toGoal);
	}

	/** The SET clause and its values for `patch`, checked; `updated_at` is always set. */
	private goalPatchSql(patch: GoalPatch): { sets: string[]; values: SQLInputValue[] } {
		const sets: string[] = [];
		const values: SQLInputValue[] = [];
		const set = (column: string, value: SQLInputValue): void => {
			sets.push(`${column} = ?`);
			values.push(value);
		};
		if (patch.status !== undefined) {
			if (!GOAL_STATUSES.has(patch.status)) throw new DeskError(`unknown goal status: ${patch.status}`);
			set("status", patch.status);
		}
		if (patch.maxTurns !== undefined) set("max_turns", wholeNumber(patch.maxTurns, "maxTurns", 1, LIMITS.maxTurns));
		if (patch.continuations !== undefined) {
			set("continuations", wholeNumber(patch.continuations, "continuations", 0, LIMITS.maxTurns));
		}
		if (patch.costUsed !== undefined) {
			if (!Number.isFinite(patch.costUsed) || patch.costUsed < 0) throw new DeskError("costUsed must be 0 or more");
			set("cost_used", patch.costUsed);
		}
		if (patch.costCheckedAt !== undefined) {
			if (typeof patch.costCheckedAt !== "string" || !STORED_TIME.test(patch.costCheckedAt)) {
				throw new DeskError("costCheckedAt must be an ISO time");
			}
			set("cost_checked_at", patch.costCheckedAt);
		}
		if (patch.attempts !== undefined) set("attempts", checkAttempts(patch.attempts));
		if (patch.staleRuns !== undefined) {
			set("stale_runs", wholeNumber(patch.staleRuns, "staleRuns", 0, LIMITS.maxStaleRuns));
		}
		if (patch.lastFailed !== undefined) {
			set("last_failed", patch.lastFailed === null ? null : checkFailedIds(patch.lastFailed));
		}
		if (patch.decisionId !== undefined) {
			set(
				"decision_id",
				patch.decisionId === null ? null : wholeNumber(patch.decisionId, "decisionId", 1, Number.MAX_SAFE_INTEGER),
			);
		}
		if (patch.blockedReason !== undefined) {
			set("blocked_reason", optional(patch.blockedReason ?? undefined, "blockedReason", LIMITS.blockedReason));
		}
		if (patch.acceptedCommands !== undefined) {
			set(
				"accepted_commands",
				patch.acceptedCommands === null ? null : checkAcceptedCommands(patch.acceptedCommands),
			);
		}
		if (patch.judgeModel !== undefined) {
			set("judge_model", optional(patch.judgeModel ?? undefined, "judgeModel", LIMITS.judgeModel));
		}
		set("updated_at", this.stamp());
		return { sets, values };
	}

	/** Apply `patch` to goal `id` when it is open (and owned by `ownerSession`, when named); the number of rows changed. */
	private applyGoalPatch(
		id: number,
		sql: { sets: string[]; values: SQLInputValue[] },
		ownerSession: string | undefined,
	): number {
		const values = [...sql.values];
		const where = ["id = ?", "status NOT IN ('achieved', 'cleared')"];
		values.push(id);
		if (ownerSession !== undefined) {
			where.push("owner_session = ?");
			values.push(ownerSession);
		}
		// Column names come from the fixed list in goalPatchSql, never from input.
		return Number(
			this.db.prepare(`UPDATE goals SET ${sql.sets.join(", ")} WHERE ${where.join(" AND ")}`).run(...values).changes,
		);
	}

	/**
	 * Update an open goal. A closed one (achieved or cleared) is never changed.
	 * With `ownerSession`, only a goal that this session still owns is changed,
	 * so a session that lost a goal cannot overwrite the new owner's state.
	 */
	updateGoal(id: number, patch: GoalPatch, ownerSession?: string): Goal {
		const changed = this.applyGoalPatch(id, this.goalPatchSql(patch), ownerSession);
		if (changed === 0) {
			const current = this.getGoal(id);
			if (current.status === "achieved" || current.status === "cleared") {
				throw new DeskError(`goal #${id} is ${current.status}`);
			}
			throw new DeskError(`goal #${id} belongs to another session`);
		}
		return this.getGoal(id);
	}

	/**
	 * Save one check of goal `goalId`: its verdicts (none is allowed) and `patch`,
	 * in one write transaction. Only an open goal that `ownerSession` still owns
	 * is written. Returns false, and writes nothing, when the goal is closed,
	 * missing or belongs to another session.
	 */
	saveCheck(goalId: number, ownerSession: string, verdicts: readonly GoalVerdict[], patch: GoalPatch): boolean {
		const owner = required(ownerSession, "owner session", LIMITS.source);
		const rows = verdictRows(verdicts);
		const sql = this.goalPatchSql(patch);
		const at = this.stamp();
		this.db.exec("BEGIN IMMEDIATE");
		try {
			if (this.applyGoalPatch(goalId, sql, owner) === 0) {
				this.db.exec("ROLLBACK");
				return false;
			}
			if (rows.length > 0) this.insertVerdicts(goalId, rows, at);
			this.db.exec("COMMIT");
			return true;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	/**
	 * Open the desk decision of a stopped goal and store its id on the goal, in
	 * one write transaction. The decision counts against `OPEN_LIMITS` as any
	 * other. Returns undefined, and writes nothing, when the goal is closed,
	 * missing or belongs to another session.
	 */
	openGoalDecision(goalId: number, ownerSession: string, input: NewDecision): Decision | undefined {
		const owner = required(ownerSession, "owner session", LIMITS.source);
		const at = this.stamp();
		const dueAt = isoDate(input.dueAt, "dueAt");
		const source = required(input.source, "source", LIMITS.source);
		const count = (sql: string, ...args: SQLInputValue[]): number =>
			Number((this.db.prepare(sql).get(...args) as Row | undefined)?.n ?? 0);
		this.db.exec("BEGIN IMMEDIATE");
		let id: number;
		try {
			const row = this.db
				.prepare(
					"SELECT id FROM goals WHERE id = ? AND owner_session = ? AND status NOT IN ('achieved', 'cleared')",
				)
				.get(goalId, owner) as Row | undefined;
			if (!row) {
				this.db.exec("ROLLBACK");
				return undefined;
			}
			id = this.insertDecisionWithinCaps(input, at, dueAt, source, count);
			this.db.prepare("UPDATE goals SET decision_id = ?, updated_at = ? WHERE id = ?").run(id, at, goalId);
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
		return this.getDecision(id);
	}

	/** The ids of the desk decisions that goals hold. Their goal acts on the answer, not the desk watcher. */
	listGoalDecisionIds(): number[] {
		const rows = this.db.prepare("SELECT decision_id FROM goals WHERE decision_id IS NOT NULL").all() as Row[];
		return rows.map((row) => Number(row.decision_id));
	}

	/**
	 * Make `ownerSession` the owner of the active or blocked goal of `workstream`;
	 * its status stays as it is. An exhausted goal is not claimed. A new owner
	 * moves the cost cutoff to now, so its earlier session cost is not added.
	 */
	claimGoal(workstream: string, ownerSession: string): Goal {
		const name = required(workstream, "workstream", LIMITS.name);
		const owner = required(ownerSession, "owner session", LIMITS.source);
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const row = this.db
				.prepare("SELECT * FROM goals WHERE workstream = ? AND status IN ('active', 'blocked')")
				.get(name) as Row | undefined;
			if (!row) throw new DeskError(`workstream "${name}" has no active or blocked goal`);
			// A goal that could never be judged is not handed on.
			if (toGoal(row).criteria.length === 0) {
				throw new DeskError(`the stored criteria of workstream "${name}" are not readable`);
			}
			// A new owner's session entries from before the claim are not the goal's cost.
			const at = this.stamp();
			if (text(row.owner_session) === owner) {
				this.db.prepare("UPDATE goals SET updated_at = ? WHERE id = ?").run(at, row.id);
			} else {
				this.db
					.prepare("UPDATE goals SET owner_session = ?, cost_checked_at = ?, updated_at = ? WHERE id = ?")
					.run(owner, at, at, row.id);
			}
			this.db.exec("COMMIT");
			return this.getGoal(Number(row.id));
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	/** Record the verdicts of one check of goal `goalId`; returns the number of that check. */
	recordVerdicts(goalId: number, verdicts: readonly GoalVerdict[]): number {
		if (verdicts.length === 0) throw new DeskError("no verdicts to record");
		const rows = verdictRows(verdicts);
		const at = this.stamp();
		this.db.exec("BEGIN IMMEDIATE");
		try {
			this.getGoal(goalId);
			const checkNo = this.insertVerdicts(goalId, rows, at);
			this.db.exec("COMMIT");
			return checkNo;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	/** Insert checked verdict rows as the next check of goal `goalId`, inside the caller's transaction. */
	private insertVerdicts(goalId: number, rows: VerdictRow[], at: string): number {
		const last = this.db.prepare("SELECT MAX(check_no) AS n FROM goal_verdicts WHERE goal_id = ?").get(goalId) as
			| Row
			| undefined;
		const checkNo = Number(last?.n ?? 0) + 1;
		const insert = this.db.prepare(
			"INSERT INTO goal_verdicts (goal_id, check_no, criterion_id, verdict, reason, regression, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		);
		for (const [criterionId, verdict, reason, regression] of rows) {
			insert.run(goalId, checkNo, criterionId, verdict, reason, regression, at);
		}
		return checkNo;
	}

	/** The latest verdict of each criterion of goal `goalId`, by criterion id. */
	lastVerdicts(goalId: number): GoalVerdictRecord[] {
		const rows = this.db
			.prepare(
				`SELECT * FROM goal_verdicts v WHERE goal_id = ? AND check_no =
				 (SELECT MAX(check_no) FROM goal_verdicts w WHERE w.goal_id = v.goal_id AND w.criterion_id = v.criterion_id)
				 ORDER BY criterion_id`,
			)
			.all(goalId);
		return (rows as Row[]).map(toGoalVerdict);
	}

	/** Every verdict of goal `goalId`, oldest check first. */
	listVerdicts(goalId: number): GoalVerdictRecord[] {
		const rows = this.db
			.prepare("SELECT * FROM goal_verdicts WHERE goal_id = ? ORDER BY check_no, criterion_id")
			.all(goalId);
		return (rows as Row[]).map(toGoalVerdict);
	}

	// -- sessions ---------------------------------------------------------------

	/** Report a session: create or replace its row, and drop rows of sessions long gone. */
	registerSession(input: SessionInput): DeskSession {
		const id = required(input.id, "session id", LIMITS.source);
		const at = this.stamp();
		this.db
			.prepare(
				`INSERT INTO sessions (id, role, status, cwd, pid, started_at, heartbeat_at) VALUES (?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(id) DO UPDATE SET role = excluded.role, status = excluded.status, cwd = excluded.cwd,
				 pid = excluded.pid, heartbeat_at = excluded.heartbeat_at`,
			)
			.run(
				id,
				checkRole(input.role),
				sessionStatus(input.status),
				optional(input.cwd, "cwd", 1000),
				input.pid ?? null,
				at,
				at,
			);
		const cutoff = new Date(this.now().getTime() - SESSION_PRUNE_MS).toISOString();
		this.db.prepare("DELETE FROM sessions WHERE heartbeat_at < ?").run(cutoff);
		// Housekeeping once per session start: the desk does not keep old work forever.
		this.prune();
		return this.getSession(id);
	}

	/** Update a registered session's role or status, and its heartbeat. */
	updateSession(id: string, patch: { role?: string; status?: SessionStatus }): DeskSession {
		const sets = ["heartbeat_at = ?"];
		const values: SQLInputValue[] = [this.stamp()];
		if (patch.role !== undefined) {
			sets.push("role = ?");
			values.push(checkRole(patch.role));
		}
		if (patch.status !== undefined) {
			sets.push("status = ?");
			values.push(sessionStatus(patch.status));
		}
		// Column names come from the fixed list above, never from input.
		const changed = this.db.prepare(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`).run(...values, id).changes;
		if (Number(changed) === 0) throw new DeskError(`session ${id} is not registered`);
		return this.getSession(id);
	}

	getSession(id: string): DeskSession {
		const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
		if (!row) throw new DeskError(`session ${id} is not registered`);
		return toSession(row);
	}

	/** The ISO-8601 cutoff before which a session's heartbeat counts as stale. */
	private liveCutoff(): string {
		return new Date(this.now().getTime() - SESSION_STALE_MS).toISOString();
	}

	/**
	 * The live session whose desk `source` tag is `source` (`pi:<id>`) — the
	 * same `SESSION_STALE_MS` freshness rule as `listSessions`. A stale row is
	 * not live, so callers describe it as ended, never by a dead role.
	 */
	sessionForSource(source: string): DeskSession | undefined {
		if (!source.startsWith("pi:")) return undefined;
		const row = this.db
			.prepare("SELECT * FROM sessions WHERE id = ? AND heartbeat_at >= ?")
			.get(source.slice(3), this.liveCutoff()) as Row | undefined;
		return row ? toSession(row) : undefined;
	}

	removeSession(id: string): void {
		this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
	}

	/** Live sessions: heartbeat within `SESSION_STALE_MS`, by role. */
	listSessions(): DeskSession[] {
		const rows = this.db
			.prepare("SELECT * FROM sessions WHERE heartbeat_at >= ? ORDER BY role, started_at")
			.all(this.liveCutoff());
		return (rows as Row[]).map(toSession);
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
	const connection = await openStore({
		path,
		packageName: "mono-desk-store",
		migrations: MIGRATIONS,
		error: fail,
		subject: "desk",
		journalRetry: true,
		now: options.now,
	});
	return new DeskStore(connection);
}

/** A backup that a migration left: `<file>.v<version>.bak`. */
export interface DeskBackup {
	path: string;
	/** The schema version of the file it copied. */
	version: number;
	/** ISO-8601 time of the copy (the file's modification time). */
	modifiedAt: string;
	size: number;
}

/** What `inspectDesk` read. Fields it could not read are absent. */
export interface DeskInspection {
	path: string;
	/** False when there is no file yet: `inspectDesk` creates none. */
	exists: boolean;
	/** Bytes of the file, and of its WAL when there is one. */
	size?: number;
	walSize?: number;
	/** The backups next to the file, newest first. */
	backups: DeskBackup[];
	/** `PRAGMA user_version` of the file. */
	version?: number;
	/** The version this code writes (`DESK_SCHEMA_VERSION`). */
	expected: number;
	openDecisions?: number;
	openWorkstreams?: number;
	/** Every session row, the ones past `SESSION_STALE_MS` too, newest heartbeat first. */
	sessions?: DeskSession[];
	/** Why the file could not be read; the fields above it hold what was read before. */
	error?: string;
}

function listDeskBackups(path: string): DeskBackup[] {
	const name = basename(path);
	let entries: string[];
	try {
		entries = readdirSync(dirname(path));
	} catch {
		return [];
	}
	const found: DeskBackup[] = [];
	for (const entry of entries) {
		const match = /^\.v(\d+)\.bak$/.exec(entry.startsWith(name) ? entry.slice(name.length) : "");
		if (!match) continue;
		const file = join(dirname(path), entry);
		const stat = statSync(file, { throwIfNoEntry: false });
		if (!stat?.isFile()) continue;
		found.push({ path: file, version: Number(match[1]), modifiedAt: stat.mtime.toISOString(), size: stat.size });
	}
	return found.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || b.version - a.version);
}

/**
 * Read the desk file without changing it: no create, no migration, no prune, no
 * WAL switch, no permission change. It opens the file read-only, so it also reads a
 * file of a newer or older schema. A file another user owns is not opened, as
 * `openDesk` refuses it too.
 */
export async function inspectDesk(path: string = defaultDeskPath()): Promise<DeskInspection> {
	const result: DeskInspection = {
		path,
		exists: false,
		backups: listDeskBackups(path),
		expected: DESK_SCHEMA_VERSION,
	};
	let stat: ReturnType<typeof statSync>;
	try {
		stat = statSync(path, { throwIfNoEntry: false });
	} catch (e) {
		result.error = e instanceof Error ? e.message : String(e);
		return result;
	}
	if (!stat) return result;
	result.exists = true;
	result.size = stat.size;
	const wal = statSync(`${path}-wal`, { throwIfNoEntry: false });
	if (wal) result.walSize = wal.size;
	const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
	if (uid !== undefined && stat.uid !== uid) {
		result.error = `the desk database ${path} belongs to another user`;
		return result;
	}
	let db: DatabaseSync | undefined;
	try {
		const { DatabaseSync } = await loadSqlite("mono-desk-store");
		const open = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
		db = open;
		result.version = Number((open.prepare("PRAGMA user_version").get() as Row | undefined)?.user_version ?? 0);
		const count = (sql: string): number => Number((open.prepare(sql).get() as Row).n);
		result.openDecisions = count("SELECT COUNT(*) AS n FROM decisions WHERE status = 'open'");
		result.openWorkstreams = count("SELECT COUNT(*) AS n FROM workstreams WHERE status != 'done'");
		const rows = open.prepare("SELECT * FROM sessions ORDER BY heartbeat_at DESC, id").all() as Row[];
		result.sessions = rows.map(toSession);
	} catch (e) {
		result.error = e instanceof Error ? e.message : String(e);
	} finally {
		db?.close();
	}
	return result;
}
