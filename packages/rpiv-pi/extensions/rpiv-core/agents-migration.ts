/**
 * One-time removal of the agent files that earlier versions copied.
 *
 * Earlier versions copied the bundled named agents into `~/.pi/agent/agents/`
 * (and, before that, into `<cwd>/.pi/agents/`) and recorded a sha256 for each
 * copy in `.mono-managed.json` (earlier name: `.rpiv-managed.json`). Nothing
 * reads those copies now. At session start this module removes each listed
 * file whose content still has the recorded hash, then removes the manifest.
 *
 * The rule is the one the old sync used for each destructive operation: delete
 * a file only when the manifest has a hash for it AND the file on disk has that
 * hash. A file that the user changed has a different hash, so it stays, and the
 * caller names it in one notice. With the manifest gone, the next run finds
 * nothing to do: the migration runs one time.
 *
 * Fail-soft: never throws. Each error goes into the result.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { isPlainObject, toErrorMessage } from "./utils.js";

export const MANIFEST_FILES = [".mono-managed.json", ".rpiv-managed.json"] as const;

export interface AgentsMigrationResult {
	/** Files deleted: their content had the hash the manifest recorded. */
	removed: string[];
	/** Files left in place: the user changed them, or the manifest had no hash. */
	kept: string[];
	errors: string[];
}

/** A manifest key must be a plain `.md` basename, never a path. */
function isManagedAgentName(name: string): boolean {
	if (name.length === 0 || name.includes("\0")) return false;
	if (name.includes("/") || name.includes("\\") || name.includes("..")) return false;
	if (isAbsolute(name)) return false;
	return name.endsWith(".md");
}

/** `dir/name`, or null when the result is not directly inside `dir`. */
function safeJoin(dir: string, name: string): string | null {
	const path = resolve(dir, name);
	return path.startsWith(resolve(dir) + sep) ? path : null;
}

/** Safe to delete only when the recorded hash is known and the file still has it. */
export function isSafeToDelete(knownHash: string, fileHash: string): boolean {
	return knownHash !== "" && fileHash === knownHash;
}

function sha256(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex");
}

/** Merge the manifests in `dir` (current name wins). Null when there is none. */
function readManifests(dir: string, result: AgentsMigrationResult): Record<string, string> | null {
	let found = false;
	const merged: Record<string, string> = {};
	for (const file of [...MANIFEST_FILES].reverse()) {
		const path = join(dir, file);
		if (!existsSync(path)) continue;
		found = true;
		try {
			const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
			if (!isPlainObject(parsed)) continue;
			for (const [name, hash] of Object.entries(parsed)) {
				if (isManagedAgentName(name)) merged[name] = typeof hash === "string" ? hash : "";
			}
		} catch (e) {
			result.errors.push(`${path}: ${toErrorMessage(e)}`);
		}
	}
	return found ? merged : null;
}

function migrateDir(dir: string, removeDirWhenEmpty: boolean, result: AgentsMigrationResult): void {
	const manifest = readManifests(dir, result);
	if (manifest === null) return;
	for (const [name, knownHash] of Object.entries(manifest)) {
		const path = safeJoin(dir, name);
		if (path === null || !existsSync(path)) continue;
		try {
			if (isSafeToDelete(knownHash, sha256(readFileSync(path)))) {
				unlinkSync(path);
				result.removed.push(path);
			} else {
				result.kept.push(path);
			}
		} catch (e) {
			result.errors.push(`${path}: ${toErrorMessage(e)}`);
		}
	}
	for (const file of MANIFEST_FILES) {
		try {
			unlinkSync(join(dir, file));
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT")
				result.errors.push(`${join(dir, file)}: ${toErrorMessage(e)}`);
		}
	}
	if (!removeDirWhenEmpty) return;
	try {
		if (readdirSync(dir).length === 0) rmdirSync(dir);
	} catch (e) {
		result.errors.push(`${dir}: ${toErrorMessage(e)}`);
	}
}

/**
 * Remove the unchanged agent copies listed in the manifests of the global
 * agents dir (`<agentDir>/agents`) and of the per-project dir
 * (`<cwd>/.pi/agents`). An empty per-project dir is removed too. The global dir
 * stays: the user can keep their own agents there.
 */
export function migrateLegacyAgents(agentDir: string, cwd: string): AgentsMigrationResult {
	const result: AgentsMigrationResult = { removed: [], kept: [], errors: [] };
	try {
		migrateDir(join(agentDir, "agents"), false, result);
		migrateDir(join(cwd, ".pi", "agents"), true, result);
	} catch (e) {
		result.errors.push(toErrorMessage(e));
	}
	return result;
}
