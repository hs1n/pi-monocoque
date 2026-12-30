/**
 * criteria — a goal is a title plus a list of criteria. This module parses
 * criteria from the inline `/goal` form and from a ticket file. Only
 * `readTicketGoal` touches the disk; the other functions are pure.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export interface Criterion {
	/** `c1`, `c2`, … in source order. */
	id: string;
	text: string;
	/** `command`: a shell command decides. `judgment`: the LLM judge decides. */
	kind: "command" | "judgment";
	/** The shell command, for a `command` criterion only. */
	command?: string;
}

export interface GoalCriteria {
	title: string;
	criteria: Criterion[];
}

/** A trailing `check: \`<cmd>\`` marker, with an optional `—` or `-` before it. */
const CHECK_MARKER = /\s*(?:[—-]\s*)?check:\s*`([^`]+)`\s*$/;

/** One criterion from its source text. A trailing `check:` marker makes it a command criterion. */
export function parseCriterion(source: string, id: string): Criterion {
	const trimmed = source.trim();
	const match = trimmed.match(CHECK_MARKER);
	if (!match) return { id, text: trimmed, kind: "judgment" };
	const command = match[1].trim();
	const text = trimmed.slice(0, match.index).trim();
	return { id, text: text || command, kind: "command", command };
}

/** Splits on each `|` that is outside a backtick span. */
export function splitOutsideBackticks(text: string): string[] {
	const parts: string[] = [];
	let current = "";
	let inCode = false;
	for (const char of text) {
		if (char === "`") inCode = !inCode;
		if (char === "|" && !inCode) {
			parts.push(current);
			current = "";
			continue;
		}
		current += char;
	}
	parts.push(current);
	return parts;
}

/**
 * The inline form: `<title> | <criterion> | <criterion> …`. Without a `|`,
 * the whole text is the title and the one criterion.
 */
export function parseInlineGoal(text: string): GoalCriteria | { error: string } {
	const segments = splitOutsideBackticks(text).map((segment) => segment.trim());
	if (segments.length === 1) {
		const criterion = parseCriterion(segments[0], "c1");
		const title = criterion.kind === "command" ? criterion.text : segments[0];
		return { title, criteria: [criterion] };
	}
	if (segments.some((segment) => !segment)) return { error: "Empty title or criterion between `|` separators." };
	const [title, ...rest] = segments;
	return { title, criteria: rest.map((segment, index) => parseCriterion(segment, `c${index + 1}`)) };
}

const TICKET_HEADING = /^#\s+\d+:\s*(.+?)\s*$/;
const ANY_HEADING = /^#\s+(.+?)\s*$/;
const OPEN_ITEM = /^- \[ \]\s+(.*)$/;
const CLOSED_ITEM = /^- \[[xX]\]/;
const FENCE = /^\s*(```|~~~)/;

/**
 * The title and the open criteria of a ticket. The title is the `# NN: title`
 * heading, else the first `# ` heading. Each top-level `- [ ]` line is a
 * criterion; an indented line right after it continues its text. `- [x]`
 * lines and lines inside code fences are ignored.
 */
export function parseTicketText(text: string): { title?: string; criteria: Criterion[] } {
	let ticketTitle: string | undefined;
	let firstTitle: string | undefined;
	const sources: string[] = [];
	let continuing = false;
	let inFence = false;
	for (const line of text.split(/\r?\n/)) {
		if (FENCE.test(line)) {
			inFence = !inFence;
			continuing = false;
			continue;
		}
		if (inFence) continue;
		const open = line.match(OPEN_ITEM);
		if (open) {
			sources.push(open[1]);
			continuing = true;
			continue;
		}
		if (continuing && /^\s+\S/.test(line) && !/^\s+- \[/.test(line)) {
			sources[sources.length - 1] += ` ${line.trim()}`;
			continue;
		}
		continuing = false;
		if (CLOSED_ITEM.test(line)) continue;
		const ticket = line.match(TICKET_HEADING);
		if (ticket && ticketTitle === undefined) ticketTitle = ticket[1];
		const heading = line.match(ANY_HEADING);
		if (heading && firstTitle === undefined) firstTitle = heading[1];
	}
	const criteria = sources
		.filter((source) => source.trim())
		.map((source, index) => parseCriterion(source, `c${index + 1}`));
	return { title: ticketTitle ?? firstTitle, criteria };
}

/**
 * Reads a ticket file for `/goal --ticket`. The path is resolved against
 * `cwd` and must stay inside it. The file must exist and have at least one
 * `- [ ]` line.
 */
export function readTicketGoal(path: string, cwd: string): GoalCriteria | { error: string } {
	const root = resolve(cwd);
	const target = resolve(root, path);
	if (!isInside(root, target)) return { error: `Ticket path is outside the project directory: ${path}` };
	if (!existsSync(target) || !statSync(target).isFile()) return { error: `Ticket file not found: ${path}` };
	// A symlink inside the project can point outside it.
	if (!isInside(realpathSync(root), realpathSync(target))) {
		return { error: `Ticket path is outside the project directory: ${path}` };
	}
	const parsed = parseTicketText(readFileSync(target, "utf8"));
	if (parsed.criteria.length === 0) return { error: `Ticket has no open \`- [ ]\` criterion: ${path}` };
	return { title: parsed.title ?? path, criteria: parsed.criteria };
}

function isInside(root: string, target: string): boolean {
	const rel = relative(root, target);
	return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** The goal as one text for the judge: the title alone when it is the only criterion. */
export function goalText(goal: GoalCriteria): string {
	const [only] = goal.criteria;
	if (goal.criteria.length === 1 && only.kind === "judgment" && only.text === goal.title) return goal.title;
	const lines = goal.criteria.map((criterion) =>
		criterion.kind === "command"
			? `- ${criterion.id}: ${criterion.text} (check: \`${criterion.command}\`)`
			: `- ${criterion.id}: ${criterion.text}`,
	);
	return `${goal.title}\n\nCriteria:\n${lines.join("\n")}`;
}
