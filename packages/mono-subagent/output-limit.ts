/**
 * output-limit — keep a child's final text inside the host's inline budget.
 *
 * Uses the host truncation helpers and spills the full text to a temp file
 * recorded in `details.fullOutputPath`, mirroring `rpiv-web-tools`' web_fetch.
 */

import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "@earendil-works/pi-coding-agent";
import type { AgentToolDetails } from "./details.js";

const TEMP_DIR_PREFIX = "mono-subagent-";
const RESULT_FILE_NAME = "result.txt";

/**
 * Spill directories older than this are removed at session start.
 * Keep in sync with `rpiv-web-tools/providers/spill.ts`: both spill features
 * use the same 24-hour retention policy.
 */
export const SPILL_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Truncate `text` to the host budget and spill the full text on overflow. */
export async function limitAgentOutput(text: string, details: AgentToolDetails): Promise<string> {
	const truncation = truncateHead(text, {
		maxLines: DEFAULT_MAX_LINES,
		maxBytes: DEFAULT_MAX_BYTES,
	});
	if (!truncation.truncated) return text;

	details.truncation = truncation;
	// One line longer than the byte budget comes back empty from `truncateHead`:
	// show the start of that line, cut on a character boundary, instead of nothing.
	let content = truncation.content;
	if (truncation.firstLineExceedsLimit) {
		const bytes = Buffer.from(text.split("\n", 1)[0], "utf8").subarray(0, DEFAULT_MAX_BYTES);
		content = new TextDecoder().decode(bytes).replace(/\uFFFD$/, "");
	}
	let footer =
		`\n\n[Output truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines` +
		` (${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}).`;
	try {
		const tempDir = await mkdtemp(join(tmpdir(), TEMP_DIR_PREFIX));
		const tempFile = join(tempDir, RESULT_FILE_NAME);
		await writeFile(tempFile, text, "utf8");
		details.fullOutputPath = tempFile;
		footer += ` Full output saved to: ${tempFile}]`;
	} catch {
		footer += " Full output could not be saved to a temp file.]";
	}
	if (truncation.firstLineExceedsLimit) {
		footer = footer.replace(/\]$/, ". Its first line is longer than the limit: read the file with `head -c`.]");
	}
	return content + footer;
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
		if (!name.startsWith(TEMP_DIR_PREFIX)) continue;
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
