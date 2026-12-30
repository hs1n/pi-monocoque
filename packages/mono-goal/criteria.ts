/**
 * criteria — a goal is a title plus a list of criteria. This module parses
 * criteria from the inline `/goal` form and from a ticket file. Only
 * `readTicketGoal` touches the disk; the other functions are pure.
 */

import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { LIMITS } from "@hs1n/mono-desk-store";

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

/**
 * The goal store's limits on criteria, checked here so the store never refuses
 * a goal that parsed: at most `LIMITS.criteria` criteria, each text and command
 * at most `LIMITS.criterion` characters. The title is cut to its limit, not refused.
 */
export function criteriaLimitError(criteria: readonly Criterion[]): string | undefined {
	if (criteria.length > LIMITS.criteria) return `A goal has at most ${LIMITS.criteria} criteria.`;
	for (const criterion of criteria) {
		if (criterion.text.length > LIMITS.criterion || (criterion.command?.length ?? 0) > LIMITS.criterion) {
			return `Criterion ${criterion.id} is too long: at most ${LIMITS.criterion} characters of text and of command.`;
		}
	}
	return undefined;
}

/** The form a command marker must have. Error messages name it. */
export const CHECK_FORM = "check: `<cmd>`";

/** A `check:` keyword that is not the end of a word such as `pre-check:`, followed by a backtick. */
const CHECK_CANDIDATE = /(?<!\w|\w-)check:\s*(?=`)/g;
/** The only valid marker: one single-backtick span that ends the criterion. */
const CHECK_TAIL = /^check:\s*`([^`]*)`\s*$/;
/** An empty command written as two backticks. The span scan sees an unclosed run there. */
const EMPTY_CHECK = /(?<!\w|\w-)check:\s*``(?!`)\s*(?:\||$)/;

interface CodeSpans {
	/** `[start, end)` of each backtick span, the backticks included. */
	spans: Array<[number, number]>;
	/** True when a backtick run has no closing run of the same length. That run is plain text. */
	unbalanced: boolean;
}

/**
 * The backtick spans of `text`. A span opens with a run of N backticks and
 * closes at the next run of exactly N backticks, so ``` ``a`b`` ``` is one span.
 */
function codeSpans(text: string): CodeSpans {
	const spans: Array<[number, number]> = [];
	let unbalanced = false;
	const runLength = (at: number) => {
		let end = at;
		while (text[end] === "`") end++;
		return end - at;
	};
	let i = 0;
	while (i < text.length) {
		if (text[i] !== "`") {
			i++;
			continue;
		}
		const length = runLength(i);
		let close = -1;
		for (let j = text.indexOf("`", i + length); j >= 0; ) {
			const other = runLength(j);
			if (other === length) {
				close = j;
				break;
			}
			j = text.indexOf("`", j + other);
		}
		if (close < 0) {
			unbalanced = true;
			i += length;
			continue;
		}
		spans.push([i, close + length]);
		i = close + length;
	}
	return { spans, unbalanced };
}

function insideSpan(spans: ReadonlyArray<[number, number]>, index: number): boolean {
	return spans.some(([start, end]) => index >= start && index < end);
}

/** The index of each `check:` keyword outside backtick spans that a backtick follows. */
function checkCandidates(text: string): number[] {
	const { spans } = codeSpans(text);
	return [...text.matchAll(CHECK_CANDIDATE)]
		.map((match) => match.index ?? 0)
		.filter((index) => !insideSpan(spans, index));
}

/** The marker starts the text or follows a space. */
function markerStart(text: string, at: number): boolean {
	return at === 0 || /\s/.test(text[at - 1]);
}

function markerError(source: string): { error: string } {
	return { error: `Criterion "${source}": a command marker must be ${CHECK_FORM} at the end of the criterion.` };
}

/**
 * One criterion from its source text. A trailing `` check: `<cmd>` `` marker,
 * after the start or a space, makes it a command criterion. Any other
 * `` check: ` `` outside backticks is an error, and so is an empty command.
 */
export function parseCriterion(source: string, id: string): Criterion | { error: string } {
	const trimmed = source.trim();
	const candidates = checkCandidates(trimmed);
	if (candidates.length === 0) return { id, text: trimmed, kind: "judgment" };
	if (candidates.length > 1) return markerError(trimmed);
	const [at] = candidates;
	const match = trimmed.slice(at).match(CHECK_TAIL);
	if (!match || !markerStart(trimmed, at)) return markerError(trimmed);
	const command = match[1].trim();
	if (!command) return { error: `Criterion "${trimmed}": empty command in ${CHECK_FORM}.` };
	const text = trimmed
		.slice(0, at)
		.replace(/\s*[—-]?\s*$/, "")
		.trim();
	return { id, text: text || command, kind: "command", command };
}

/** Splits on each `|` that is outside a backtick span. An unclosed backtick run is plain text here. */
export function splitOutsideBackticks(text: string): string[] {
	const { spans } = codeSpans(text);
	const parts: string[] = [];
	let from = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== "|" || insideSpan(spans, i)) continue;
		parts.push(text.slice(from, i));
		from = i + 1;
	}
	parts.push(text.slice(from));
	return parts;
}

/**
 * The inline form: `<title> | <criterion> | <criterion> …`. Without a `|`,
 * the whole text is the title and the one criterion. A literal `|` must be
 * inside backticks. An unclosed backtick, an empty part or a command marker
 * in the title is an error.
 */
export function parseInlineGoal(text: string): GoalCriteria | { error: string } {
	if (EMPTY_CHECK.test(text)) return { error: `Empty command in ${CHECK_FORM}.` };
	const segments = splitOutsideBackticks(text).map((segment) => segment.trim());
	if (segments.length > 1 && segments.some((segment) => !segment)) {
		return { error: "Empty title or criterion between `|` separators." };
	}
	let goal: GoalCriteria;
	if (segments.length === 1) {
		const criterion = parseCriterion(segments[0], "c1");
		if ("error" in criterion) return criterion;
		goal = { title: criterion.kind === "command" ? criterion.text : segments[0], criteria: [criterion] };
	} else {
		const [title, ...rest] = segments;
		if (checkCandidates(title).length > 0) {
			return { error: `The title "${title}" has a command marker. Put ${CHECK_FORM} in a criterion after a \`|\`.` };
		}
		const criteria: Criterion[] = [];
		for (const [index, segment] of rest.entries()) {
			const criterion = parseCriterion(segment, `c${index + 1}`);
			if ("error" in criterion) return criterion;
			criteria.push(criterion);
		}
		goal = { title, criteria };
	}
	if (codeSpans(text).unbalanced) return { error: "A backtick span is not closed." };
	const tooBig = criteriaLimitError(goal.criteria);
	return tooBig ? { error: tooBig } : goal;
}

const TICKET_HEADING = /^#\s+\d+:\s*(.+?)\s*$/;
const ANY_HEADING = /^#\s+(.+?)\s*$/;
const OPEN_ITEM = /^- \[ \]\s+(.*)$/;
const CLOSED_ITEM = /^- \[[xX]\]/;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/;

/** The opening fence of `line` as its character and length, or `undefined`. */
function fenceOpener(line: string): { char: string; length: number } | undefined {
	const match = line.match(FENCE_OPEN);
	if (!match) return undefined;
	const [, run, info] = match;
	// A backtick fence cannot have a backtick in its info string: ```x``` is inline code.
	if (run[0] === "`" && info.includes("`")) return undefined;
	return { char: run[0], length: run.length };
}

/** True when `line` closes `fence`: a run of the same character, at least as long, and nothing after it. */
function closesFence(line: string, fence: { char: string; length: number }): boolean {
	const match = line.match(/^\s*(`+|~+)\s*$/);
	return !!match && match[1][0] === fence.char && match[1].length >= fence.length;
}

/**
 * The title and the open criteria of a ticket. The title is the `# NN: title`
 * heading, else the first `# ` heading. Each top-level `- [ ]` line is a
 * criterion; an indented line right after it continues its text. `- [x]`
 * lines and lines inside code fences are ignored. A UTF-8 BOM is dropped. An
 * invalid command marker gives `error`.
 */
export function parseTicketText(text: string): { title?: string; criteria: Criterion[]; error?: string } {
	let ticketTitle: string | undefined;
	let firstTitle: string | undefined;
	const sources: string[] = [];
	let continuing = false;
	let fence: { char: string; length: number } | undefined;
	for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
		if (fence) {
			if (closesFence(line, fence)) fence = undefined;
			continue;
		}
		const opener = fenceOpener(line);
		if (opener) {
			fence = opener;
			continuing = false;
			continue;
		}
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
	const title = ticketTitle ?? firstTitle;
	const criteria: Criterion[] = [];
	for (const source of sources.filter((item) => item.trim())) {
		const criterion = parseCriterion(source, `c${criteria.length + 1}`);
		if ("error" in criterion) return { title, criteria: [], error: criterion.error };
		criteria.push(criterion);
	}
	return { title, criteria };
}

function errorReason(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Reads a ticket file for `/goal --ticket`. The path is resolved against
 * `cwd` and must stay inside it, also after symlinks. The file must exist and
 * have at least one `- [ ]` line. Every failure, a file system error included,
 * is returned as `{ error }` and never thrown.
 */
export function readTicketGoal(path: string, cwd: string): GoalCriteria | { error: string } {
	const root = resolve(cwd);
	const target = resolve(root, path);
	const outside = { error: `Ticket path is outside the project directory: ${path}` };
	if (!isInside(root, target)) return outside;
	let text: string;
	try {
		let isFile: boolean;
		try {
			isFile = statSync(target).isFile();
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR") isFile = false;
			else throw error;
		}
		if (!isFile) return { error: `Ticket file not found: ${path}` };
		// A symlink inside the project can point outside it.
		if (!isInside(realpathSync(root), realpathSync(target))) return outside;
		text = readFileSync(target, "utf8");
	} catch (error) {
		return { error: `Cannot read ticket ${path}: ${errorReason(error)}` };
	}
	const parsed = parseTicketText(text);
	if (parsed.error) return { error: `Ticket ${path}: ${parsed.error}` };
	if (parsed.criteria.length === 0) return { error: `Ticket has no open \`- [ ]\` criterion: ${path}` };
	const tooBig = criteriaLimitError(parsed.criteria);
	if (tooBig) return { error: `Ticket ${path}: ${tooBig}` };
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
