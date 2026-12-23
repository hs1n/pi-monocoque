/**
 * output-limit — keep a child's final text inside the host's inline budget.
 *
 * Uses the host truncation helpers and spills the full text to a temp file
 * recorded in `details.fullOutputPath`, mirroring `rpiv-web-tools`' web_fetch.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "@earendil-works/pi-coding-agent";
import type { AgentToolDetails } from "./details.js";

const TEMP_DIR_PREFIX = "mono-subagent-";
const RESULT_FILE_NAME = "result.txt";

/** Truncate `text` to the host budget and spill the full text on overflow. */
export async function limitAgentOutput(text: string, details: AgentToolDetails): Promise<string> {
	const truncation = truncateHead(text, {
		maxLines: DEFAULT_MAX_LINES,
		maxBytes: DEFAULT_MAX_BYTES,
	});
	if (!truncation.truncated) return text;

	details.truncation = truncation;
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
	return truncation.content + footer;
}
