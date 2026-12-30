/**
 * `/desk doctor` — a read-only health report of the desk file, for the user only.
 *
 * It reads the file through `inspectDesk`, which opens it read-only: no create,
 * no migration, no prune. It does not use the shared connection, since a first
 * open of that one creates or migrates the file. The text goes to the user's
 * screen only: it starts no turn and does not enter the model's context.
 */

import { type DeskInspection, type DeskSession, inspectDesk, SESSION_STALE_MS } from "@hs1n/mono-desk-store";
import { deskFilePath } from "./desk.js";
import { ago, safeText } from "./render.js";

/** The stale rule, as the report states it: the desk's own rule for a session that is gone. */
export const STALE_RULE = `a session is stale when it has not reported for ${SESSION_STALE_MS / 1000} s: it ended or crashed; the next session start deletes rows older than 24 h`;

function bytes(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function schemaLine(seen: DeskInspection): string {
	if (seen.version === undefined) return `Schema: not read; this code expects ${seen.expected}.`;
	const both = `${seen.version} in the file, ${seen.expected} expected by this code`;
	if (seen.version === seen.expected) return `Schema: ${both}: OK.`;
	if (seen.version > seen.expected) {
		return `Schema: ${both}: the file is newer. Update the extensions and reload Pi (/reload).`;
	}
	return `Schema: ${both}: the file is older. The next open migrates it, after a backup.`;
}

/** The report text for what `inspectDesk` read, at `now`. */
export function formatDoctor(seen: DeskInspection, now: Date): string {
	const lines = ["Desk doctor (read-only: it changes nothing)."];
	const path = safeText(seen.path);
	if (!seen.exists && seen.error === undefined) {
		lines.push(`No desk file at ${path} yet. A Pi session with mono-desk makes it when it starts.`);
	} else {
		const wal = seen.walSize === undefined ? "" : `, WAL ${bytes(seen.walSize)}`;
		lines.push(`File: ${path}${seen.size === undefined ? "" : ` (${bytes(seen.size)}${wal})`}.`);
		lines.push(schemaLine(seen));
	}
	if (seen.backups.length === 0) lines.push("Backups: none.");
	else {
		lines.push(`Backups (a migration keeps the 2 newest):`);
		for (const b of seen.backups) {
			lines.push(`- ${safeText(b.path)}: schema ${b.version}, ${bytes(b.size)}, ${ago(b.modifiedAt, now)}`);
		}
	}
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
	if (seen.openDecisions !== undefined && seen.openWorkstreams !== undefined) {
		lines.push(`Open: ${plural(seen.openDecisions, "decision")}, ${plural(seen.openWorkstreams, "workstream")}.`);
	}
	if (seen.sessions !== undefined) lines.push(...sessionLines(seen.sessions, now));
	if (seen.error !== undefined) {
		// A file that opened gave part of the report: say what is missing, not that nothing was read.
		const lead = seen.version === undefined ? "Cannot read the desk at" : "Could not read all of the desk at";
		lines.push(`${lead} ${path}: ${safeText(seen.error)}`);
	}
	return lines.join("\n");
}

function sessionLines(sessions: readonly DeskSession[], now: Date): string[] {
	const lines: string[] = [];
	const cutoff = now.getTime() - SESSION_STALE_MS;
	const stale = sessions.filter((s) => !(Date.parse(s.heartbeatAt) >= cutoff));
	lines.push(`Sessions: ${sessions.length} known, ${stale.length} stale (${STALE_RULE}).`);
	for (const s of sessions) {
		const mark = stale.includes(s) ? " (stale)" : "";
		lines.push(`- ${safeText(s.role)}: ${s.status}, last seen ${ago(s.heartbeatAt, now)}${mark}`);
	}
	return lines;
}

/** `/desk doctor`: read the desk file and say how it is. */
export async function deskDoctor(now: Date = new Date()): Promise<string> {
	return formatDoctor(await inspectDesk(deskFilePath()), now);
}
