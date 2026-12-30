import {
	chmodSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { loadSqlite } from "./sqlite.js";
import type { ErrorFactory } from "./validate.js";

/** Wait this long for another writer's lock before failing. */
export const BUSY_TIMEOUT_MS = 5000;

type Row = Record<string, SQLInputValue>;

/** An opened store: its SQLite handle plus the small operations every store shares. */
export interface StoreConnection {
	readonly path: string;
	/** The open `node:sqlite` handle for the store's own queries. */
	readonly db: DatabaseSync;
	now(): Date;
	dataVersion(): number;
	checkpoint(): void;
	close(): void;
}

export interface OpenStoreOptions {
	/** Database file; `":memory:"` for a throwaway store. */
	path: string;
	/** Schema versions applied in order; `PRAGMA user_version` records how many ran. */
	migrations: readonly string[];
	/** Consumer package name used in the `node:sqlite` unavailable error. */
	packageName: string;
	/** Factory for errors raised while checking or applying migrations. */
	error: ErrorFactory;
	/** Subject in `the <subject> database is schema ...` when a database is too new. */
	subject: string;
	/** Clock for the store, for tests. */
	now?: () => Date;
	/** Retry `PRAGMA journal_mode = WAL` briefly on SQLITE_BUSY. */
	journalRetry?: boolean;
}

/** Backups of the file before a migration that each store keeps; older ones are deleted. */
export const KEPT_BACKUPS = 2;

/** What a too-new error carries, read back with `schemaTooNew`. */
export interface SchemaTooNew {
	/** The schema version of the file. */
	readonly version: number;
	/** The newest schema version this code knows. */
	readonly known: number;
	/** The newest backup with a schema this code knows, when one exists. */
	readonly backup?: string;
}

/** The backup that a migration from `version` writes: `<file>.v<version>.bak`. */
export function backupPath(path: string, version: number): string {
	return `${path}.v${version}.bak`;
}

/** The backups of `path` in its folder, as `[file, version]`. */
function listBackups(path: string): Array<[string, number]> {
	const name = basename(path);
	let entries: string[];
	try {
		entries = readdirSync(dirname(path));
	} catch {
		return [];
	}
	const found: Array<[string, number]> = [];
	for (const entry of entries) {
		const match = /^\.v(\d+)\.bak$/.exec(entry.startsWith(name) ? entry.slice(name.length) : "");
		if (match) found.push([join(dirname(path), entry), Number(match[1])]);
	}
	return found;
}

/** The backups of `path`, newest first by time and then by version, as `[file, version]`. */
function backupsNewestFirst(path: string): Array<[string, number]> {
	return listBackups(path)
		.map(([file, v]): [string, number, number] => [file, v, statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0])
		.sort((a, b) => b[2] - a[2] || b[1] - a[1])
		.map(([file, v]): [string, number] => [file, v]);
}

/**
 * The newest backup of `path` by time with a schema this code knows, or
 * undefined. By time, not by version: after a roll back and a new migration, an
 * older backup of a higher version holds stale rows.
 */
function rollbackBackup(path: string, known: number): string | undefined {
	if (path === ":memory:") return undefined;
	return backupsNewestFirst(path).find(([, v]) => v <= known)?.[0];
}

/** The too-new details of an error from `openStore`, or undefined for any other value. */
export function schemaTooNew(error: unknown): SchemaTooNew | undefined {
	if (!(error instanceof Error)) return undefined;
	const info = (error as { schemaTooNew?: unknown }).schemaTooNew;
	if (typeof info !== "object" || info === null) return undefined;
	const { version, known, backup } = info as Record<string, unknown>;
	if (typeof version !== "number" || typeof known !== "number") return undefined;
	return typeof backup === "string" ? { version, known, backup } : { version, known };
}

function schemaVersion(
	db: DatabaseSync,
	path: string,
	migrations: readonly string[],
	error: ErrorFactory,
	subject: string,
): number {
	const version = Number((db.prepare("PRAGMA user_version").get() as Row | undefined)?.user_version ?? 0);
	if (version > migrations.length) {
		// A newer copy of the extension migrated it: this process runs the old one.
		const known = migrations.length;
		const backup = rollbackBackup(path, known);
		// The message names no backup: a restore needs every session closed and the
		// WAL removed first, so only a caller that gives all the steps names it.
		const tooNew = error(
			`the ${subject} database is schema ${version}, newer than this code knows (${known}); update the extension and reload Pi (/reload)`,
		);
		const info: SchemaTooNew = backup === undefined ? { version, known } : { version, known, backup };
		Object.defineProperty(tooNew, "schemaTooNew", { value: info, enumerable: false });
		throw tooNew;
	}
	return version;
}

/**
 * Copy the store at `version` to `<file>.v<version>.bak` before a migration.
 * The caller holds the write lock, so the copy is the exact file that the
 * migration changes. `VACUUM INTO` runs on a second connection (it cannot run
 * in a transaction) and reads the WAL too. The copy goes to a temp file made
 * with mode 0600 first, so others can never read it, and is then renamed.
 * Only the newest `KEPT_BACKUPS` backups by time stay; the new one always stays.
 */
function backupStore(
	Database: typeof DatabaseSync,
	path: string,
	version: number,
	target: number,
	error: ErrorFactory,
	subject: string,
): void {
	const backup = backupPath(path, version);
	const temp = `${path}-backup-${process.pid}`;
	try {
		rmSync(temp, { force: true });
		closeSync(openSync(temp, "wx", 0o600));
		const source = new Database(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
		try {
			source.prepare("VACUUM INTO ?").run(temp);
		} finally {
			source.close();
		}
		chmodSync(temp, 0o600);
		renameSync(temp, backup);
	} catch (e) {
		try {
			rmSync(temp, { force: true });
		} catch {
			// The next open uses the same name and removes it first.
		}
		const message = e instanceof Error ? e.message : String(e);
		const failed = error(
			`cannot back up the ${subject} database ${path} to ${backup} before migration to schema ${target}: ${message}; the database was not changed`,
		);
		failed.cause = e;
		throw failed;
	}
	const older = backupsNewestFirst(path).filter(([file]) => file !== backup);
	for (const [file] of older.slice(KEPT_BACKUPS - 1)) {
		try {
			rmSync(file, { force: true });
		} catch {
			// An old backup that cannot be deleted stays.
		}
	}
}

/**
 * Apply the pending migrations, one transaction each. The version is read again
 * under the write lock, so two processes opening a new store at once do not both
 * run the same migration. Before the first migration of an existing store (schema
 * above 0), the file is backed up under that lock. When the version under the
 * lock is not the one read first, another process migrates the file and made
 * its own backup, so this one makes none. A failed backup throws and migrates
 * nothing: migrations go forward only, and the backup is the way back.
 */
function migrate(
	Database: typeof DatabaseSync,
	db: DatabaseSync,
	path: string,
	migrations: readonly string[],
	error: ErrorFactory,
	subject: string,
): void {
	const first = schemaVersion(db, path, migrations, error, subject);
	let backedUp = path === ":memory:" || first === 0;
	while (schemaVersion(db, path, migrations, error, subject) < migrations.length) {
		db.exec("BEGIN IMMEDIATE");
		try {
			const v = schemaVersion(db, path, migrations, error, subject);
			if (v < migrations.length) {
				if (!backedUp && v === first) backupStore(Database, path, v, migrations.length, error, subject);
				backedUp = true;
				db.exec(migrations[v]);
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
 * Refuse a store another user could have prepared: a database file owned by
 * someone else, or a folder owned by someone else that others can write (and
 * that is not sticky, as /tmp is). Such
 * a file could hold rows written to steer this user's agents. POSIX only;
 * where `process.getuid` is missing (Windows) nothing is checked.
 */
export function assertOwnStore(path: string, error: ErrorFactory, subject: string): void {
	const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
	if (uid === undefined || path === ":memory:") return;
	const folder = statSync(dirname(path), { throwIfNoEntry: false });
	// A sticky folder such as /tmp lets nobody else replace this user's files in it.
	if (folder && folder.uid !== uid && (folder.mode & 0o022) !== 0 && (folder.mode & 0o1000) === 0) {
		throw error(`the ${subject} folder ${dirname(path)} belongs to another user and others can write to it`);
	}
	const file = statSync(path, { throwIfNoEntry: false });
	if (file && file.uid !== uid) throw error(`the ${subject} database ${path} belongs to another user`);
}

/**
 * Whether the store may set its folder's mode: the folder was just created for
 * it, or holds nothing but this store's files. A caller that passes a path in a
 * folder of its own (a project, the cwd) keeps that folder's mode.
 */
function ownsFolder(path: string, created: boolean): boolean {
	if (created) return true;
	const name = basename(path);
	try {
		// `<name>-wal`, `<name>-shm`, the backup temp file, and the backups `<name>.v<N>.bak`.
		return readdirSync(dirname(path)).every(
			(entry) =>
				entry === name ||
				entry.startsWith(`${name}-`) ||
				(entry.startsWith(name) && /^\.v\d+\.bak$/.test(entry.slice(name.length))),
		);
	} catch {
		return false;
	}
}

/**
 * Keep the store private: the folder 0700 (when it is the store's, see
 * `ownsFolder`), the database and its WAL/SHM files 0600. `mkdirSync`'s mode only
 * applies to a folder it creates, and SQLite creates its files with the umask, so
 * both are set here. A file owned by someone else cannot be changed; that is left
 * to the file system to refuse.
 */
function restrictPermissions(path: string, createdFolder: boolean): void {
	const targets: Array<[string, number]> = [
		...(ownsFolder(path, createdFolder) ? ([[dirname(path), 0o700]] as Array<[string, number]>) : []),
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

/** A number that changes when another connection commits to the file. */
function dataVersion(db: DatabaseSync): number {
	return Number((db.prepare("PRAGMA data_version").get() as Row | undefined)?.data_version ?? 0);
}

/** Empty the WAL when possible; a busy WAL stays until a later checkpoint. */
function checkpoint(db: DatabaseSync): void {
	try {
		db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
	} catch {
		// Another connection is reading; a later checkpoint clears the WAL.
	}
}

/** Close the database if it is still open. */
function closeStore(db: DatabaseSync): void {
	if (db.isOpen) db.close();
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
async function enableWal(db: DatabaseSync, retry: boolean): Promise<void> {
	if (!retry) {
		db.exec("PRAGMA journal_mode = WAL");
		return;
	}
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
 * Open (and create or migrate) a store. WAL mode and a busy timeout let several
 * processes write at once; deleted rows are overwritten with `secure_delete`.
 */
export async function openStore(options: OpenStoreOptions): Promise<StoreConnection> {
	const { path, migrations, packageName, error, subject, now = () => new Date(), journalRetry = false } = options;
	const { DatabaseSync } = await loadSqlite(packageName);
	// A raw SQLite or fs error ("file is not a database", EACCES, "database is
	// locked") names neither the store nor its file: say both, keep the cause.
	const ownKind = error("").constructor;
	const named = (e: unknown): Error => {
		if (e instanceof Error && e.constructor === ownKind) return e;
		const message = e instanceof Error ? e.message : String(e);
		const wrapped = error(`cannot open the ${subject} database ${path}: ${message}`);
		wrapped.cause = e;
		return wrapped;
	};
	const createdFolder = path !== ":memory:" && !existsSync(dirname(path));
	let db: InstanceType<typeof DatabaseSync>;
	try {
		if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		assertOwnStore(path, error, subject);
		db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
	} catch (e) {
		throw named(e);
	}
	try {
		if (path !== ":memory:") await enableWal(db, journalRetry);
		db.exec("PRAGMA foreign_keys = ON");
		// Deleted store text is overwritten, not left in free pages.
		db.exec("PRAGMA secure_delete = ON");
		migrate(DatabaseSync, db, path, migrations, error, subject);
		if (path !== ":memory:") restrictPermissions(path, createdFolder);
	} catch (e) {
		db.close();
		throw named(e);
	}
	return {
		path,
		db,
		now,
		dataVersion: () => dataVersion(db),
		checkpoint: () => checkpoint(db),
		close: () => closeStore(db),
	};
}
