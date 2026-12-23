/**
 * spill — temp-file storage for a truncated web_fetch body.
 *
 * Spill directories live under the system temp folder (`rpiv-fetch-*`).
 * `pruneSpillDirs` removes directories older than `SPILL_RETENTION_MS` at
 * session start, so a long-lived machine does not accumulate them forever.
 */

import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SPILL_DIR_PREFIX = "rpiv-fetch-";
const SPILL_FILE_NAME = "content.txt";

/**
 * Spill directories older than this are removed at session start.
 * Keep in sync with `mono-subagent/output-limit.ts`: both spill features use
 * the same 24-hour retention policy.
 */
export const SPILL_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Write the full body to a fresh temp directory and return the file path. */
export async function spillToTempFile(content: string): Promise<string> {
	const tempDir = await mkdtemp(join(tmpdir(), SPILL_DIR_PREFIX));
	const tempFile = join(tempDir, SPILL_FILE_NAME);
	await writeFile(tempFile, content, "utf8");
	return tempFile;
}

/**
 * Remove spill directories older than `SPILL_RETENTION_MS`. Best effort: a
 * missing base dir or an unreadable/removable entry is skipped, never thrown.
 * Returns the number of directories removed.
 */
export async function pruneSpillDirs(now = Date.now(), base = tmpdir()): Promise<number> {
	let entries: string[];
	try {
		entries = await readdir(base);
	} catch {
		return 0;
	}
	let removed = 0;
	for (const name of entries) {
		if (!name.startsWith(SPILL_DIR_PREFIX)) continue;
		const dir = join(base, name);
		try {
			const info = await stat(dir);
			if (!info.isDirectory()) continue;
			if (now - info.mtimeMs < SPILL_RETENTION_MS) continue;
			await rm(dir, { recursive: true, force: true });
			removed += 1;
		} catch {
			// best effort per entry
		}
	}
	return removed;
}
