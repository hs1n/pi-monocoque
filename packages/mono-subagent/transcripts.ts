/**
 * transcripts — where child sessions keep their transcripts, and how long.
 *
 * Each child writes a normal Pi session file (JSONL) through `SessionManager`:
 *
 *   <agentDir>/subagents/<parent-session-id>/<timestamp>_<child-session-id>.jsonl
 *
 * `<agentDir>` is the Pi agent dir (`~/.pi/agent` by default). The session
 * header names the parent session file in `parentSession`, when the parent has one.
 * `pruneTranscripts` deletes files older than the retention time.
 */

import { lstatSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/** The folder under the agent dir that holds all child transcripts. */
export const TRANSCRIPTS_DIR_NAME = "subagents";

/** Transcripts older than this many days are deleted at session start. */
export const TRANSCRIPT_RETENTION_DAYS = 14;

export const TRANSCRIPT_RETENTION_MS = TRANSCRIPT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** `<agentDir>/subagents`. */
export function transcriptsRoot(agentDir: string): string {
	return join(agentDir, TRANSCRIPTS_DIR_NAME);
}

/** Keep only characters that are safe in one path segment. */
function safeSegment(value: string): string {
	const cleaned = value.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
	return cleaned || "unknown-session";
}

/** `<agentDir>/subagents/<parent-session-id>`. */
export function transcriptDir(agentDir: string, parentSessionId: string): string {
	return join(transcriptsRoot(agentDir), safeSegment(parentSessionId));
}

/**
 * Delete each file under `root` (one folder level deep) whose last change is
 * older than `maxAgeMs`, then remove folders that are empty. Returns the number
 * of deleted files. Never throws: a failed delete stays for the next run.
 */
export function pruneTranscripts(root: string, now: number, maxAgeMs: number = TRANSCRIPT_RETENTION_MS): number {
	let deleted = 0;
	let folders: string[];
	try {
		folders = readdirSync(root);
	} catch {
		return 0;
	}
	for (const name of folders) {
		const folder = join(root, name);
		try {
			// lstat: a symlink is neither a directory nor a file, so it is skipped.
			if (!lstatSync(folder).isDirectory()) continue;
			for (const file of readdirSync(folder)) {
				const path = join(folder, file);
				try {
					const stat = lstatSync(path);
					if (stat.isFile() && now - stat.mtimeMs > maxAgeMs) {
						rmSync(path, { force: true });
						deleted++;
					}
				} catch {
					// skip this file
				}
			}
			if (readdirSync(folder).length === 0) rmdirSync(folder);
		} catch {
			// skip this folder
		}
	}
	return deleted;
}
