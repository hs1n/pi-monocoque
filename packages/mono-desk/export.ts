/**
 * `/desk export [<workstream>]` — one workstream, or all open ones, as a
 * Markdown file, for the user only. Nothing enters the model's context.
 *
 * The file goes to `<cwd>/.artifacts/` when that folder exists, else to `<cwd>`,
 * as `desk-export-<name>-<YYYY-MM-DD>.md`; an existing file is never replaced
 * (`-2`, `-3`, … is added). It holds what `/desk` shows: an asker is named as
 * `/desk` names it (a live role, `an ended session`, or an external name),
 * never by a session id, source tag, folder or process id.
 *
 * Desk text is agent and user text. It goes into the file as written, in a code
 * fence longer than any backtick run in it, so no text can close the fence.
 * Only control characters and bidi overrides are removed: they change what a
 * reader sees, not what the text says.
 */

import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Decision, DeskError, type DeskStore, type Workstream } from "@hs1n/mono-desk-store";
import { describeAsker, displayAsker, localDayStart, safeText } from "./render.js";

/** At most this many files with one name: a suffix past it is refused. */
const MAX_SUFFIX = 1000;

/** Text for the file: no terminal escapes and no bidi overrides; line breaks stay. */
function fileText(value: string): string {
	return value
		.replace(/\r\n?/g, "\n")
		.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, " ")
		.replace(/[\u202a-\u202e\u2066-\u2069]/g, "");
}

/** `value` in a fence one backtick longer than its longest backtick run (at least 3). */
export function fenced(value: string): string {
	const text = fileText(value);
	const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
	const fence = "`".repeat(Math.max(3, longest + 1));
	return `${fence}text\n${text}\n${fence}`;
}

/** A labelled free-text field, or nothing when it is absent or empty. */
function field(label: string, value: string | undefined): string[] {
	return value === undefined || value === "" ? [] : [`**${label}**`, "", fenced(value), ""];
}

/** A workstream name as a file-name part: letters, digits, `.`, `_` and `-` only. */
export function slug(name: string): string {
	const part = name
		.normalize("NFKC")
		.replace(/[^\p{L}\p{N}._-]+/gu, "-")
		.replace(/^[.-]+/, "")
		.replace(/-+$/, "")
		.slice(0, 60);
	return part === "" ? "workstream" : part;
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** The local day of `now` as `YYYY-MM-DD`. */
function day(now: Date): string {
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function sameName(a: string | undefined, b: string): boolean {
	return a !== undefined && a.toLowerCase() === b.toLowerCase();
}

function decisionSection(desk: DeskStore, d: Decision, sessionId: string): string[] {
	const asker = displayAsker(describeAsker(desk, d.source, sessionId), d);
	const lines = [`#### Decision #${d.id} (${d.status})`, ""];
	lines.push(`- Asked by: ${safeText(asker)}, at ${d.createdAt}`);
	if (d.dueAt) lines.push(`- Due: ${d.dueAt}`);
	if (d.recommended !== undefined) lines.push(`- Recommended: option ${d.recommended + 1}`);
	if (d.revisedAt) lines.push(`- Revised: ${d.revisedAt}`);
	if (d.status === "decided") lines.push(`- Answered by: ${d.answeredBy ?? "unknown"}, at ${d.updatedAt}`);
	if (d.status === "withdrawn") lines.push(`- Withdrawn by: ${d.withdrawnBy ?? "unknown"}, at ${d.updatedAt}`);
	lines.push("");
	lines.push(...field("Question", d.question));
	d.options.forEach((o, i) => {
		lines.push(...field(`Option ${i + 1}`, o));
	});
	lines.push(...field("Context", d.context));
	lines.push(...field("Your question back", d.askedBack));
	lines.push(...field("Answer", d.answer));
	return lines;
}

function workstreamSection(desk: DeskStore, w: Workstream, sessionId: string): { lines: string[]; decisions: number } {
	const lines = [`## Workstream ${JSON.stringify(safeText(w.name))}`, ""];
	lines.push(`- Status: ${w.status}`);
	if (w.owner) lines.push(`- Owner: ${safeText(w.owner)}`);
	lines.push(`- Created: ${w.createdAt}`, `- Updated: ${w.updatedAt}`, "");
	lines.push(...field("Next step", w.next));
	lines.push(...field("Blocked on", w.blockedOn));
	lines.push(...field("Your question", w.asked));
	lines.push(...field("Last reply", w.reply));
	const events = desk
		.listWorkstreamEvents("", desk.countWorkstreamEvents(""))
		.filter((e) => sameName(e.workstream, w.name));
	lines.push("### Event log", "");
	if (events.length === 0) lines.push("No changes recorded.", "");
	for (const e of events) {
		const who = e.by === "user" ? "you" : e.role !== undefined ? `agent (${safeText(e.role)})` : "agent";
		const status = e.statusFrom === undefined ? `created as ${e.statusTo}` : `${e.statusFrom} -> ${e.statusTo}`;
		lines.push(`- ${e.at}, ${who}: ${status}`, "");
		if (e.next === "") lines.push("Next step cleared.", "");
		else lines.push(...field("Next step", e.next));
		if (e.blockedOn === "") lines.push("Blocker cleared.", "");
		else lines.push(...field("Blocked on", e.blockedOn));
		if (e.asked === "") lines.push("Question taken back.", "");
		else lines.push(...field("Question", e.asked));
		lines.push(...field("Reply", e.reply));
	}
	const decisions = desk.listDecisions("all").filter((d) => sameName(d.workstream, w.name));
	lines.push("### Decisions", "");
	if (decisions.length === 0) lines.push("No decisions name this workstream.", "");
	for (const d of decisions) lines.push(...decisionSection(desk, d, sessionId));
	return { lines, decisions: decisions.length };
}

/** The workstreams `/desk` lists: the open ones, and the ones done today. */
function visibleWorkstreams(desk: DeskStore): Workstream[] {
	const seen = new Set<string>();
	return [...desk.listWorkstreams(), ...desk.listDoneSince(localDayStart(desk.now()))].filter((w) => {
		if (seen.has(w.name)) return false;
		seen.add(w.name);
		return true;
	});
}

/** The folder an export goes to: `<cwd>/.artifacts` when it is a folder, else `<cwd>`. */
export function exportFolder(cwd: string): string {
	const artifacts = join(cwd, ".artifacts");
	return statSync(artifacts, { throwIfNoEntry: false })?.isDirectory() ? artifacts : cwd;
}

/** Write `text` to a new file in `folder`, never over an existing one; returns its path. */
function writeNew(folder: string, base: string, text: string): string {
	for (let n = 1; n <= MAX_SUFFIX; n++) {
		const path = join(folder, `${base}${n === 1 ? "" : `-${n}`}.md`);
		try {
			writeFileSync(path, text, { flag: "wx", mode: 0o600 });
			return path;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		}
	}
	throw new DeskError(`${MAX_SUFFIX} exports named ${base} exist in ${folder}; move some away`);
}

export interface ExportResult {
	path: string;
	workstreams: number;
	decisions: number;
}

/**
 * Export `name` (any workstream `/desk` lists), or all open workstreams when
 * `name` is undefined. Throws `DeskError` for a name `/desk` does not list,
 * or when no workstream is open.
 */
export function exportDesk(desk: DeskStore, cwd: string, name: string | undefined, sessionId: string): ExportResult {
	const listed = visibleWorkstreams(desk);
	let chosen: Workstream[];
	if (name === undefined) {
		chosen = listed.filter((w) => w.status !== "done");
		if (chosen.length === 0) throw new DeskError("no workstream is open, so there is nothing to export");
	} else {
		const found = listed.find((w) => sameName(w.name, name.trim()));
		if (!found) throw new DeskError(`no workstream ${JSON.stringify(safeText(name))} on the desk`);
		chosen = [found];
	}
	const now = desk.now();
	const title = name === undefined ? "all open workstreams" : `workstream ${JSON.stringify(safeText(chosen[0].name))}`;
	const lines = [`# Desk export: ${title}`, "", `Exported at ${now.toISOString()}.`, ""];
	let decisions = 0;
	for (const w of chosen) {
		const section = workstreamSection(desk, w, sessionId);
		lines.push(...section.lines);
		decisions += section.decisions;
	}
	const base = `desk-export-${name === undefined ? "all" : slug(chosen[0].name)}-${day(now)}`;
	const path = writeNew(exportFolder(cwd), base, `${lines.join("\n").trimEnd()}\n`);
	return { path, workstreams: chosen.length, decisions };
}
