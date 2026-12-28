/**
 * edit-guard — pure verdicts for oversized or repeated edit/write calls.
 *
 * Shared by `mono-edit-guard` (main session) and the `worker` child guard in
 * `mono-subagent`. The guard targets two failure modes of a long model output:
 * - one call that carries more text than a model writes reliably;
 * - an output that has degenerated into a run of repeated lines.
 *
 * A block reason names the problem and tells the model how to retry. The retry
 * is a set of smaller calls, so the guard steers the work toward small changes.
 */

import type { GuardVerdict } from "./rules.js";

export interface EditGuardLimits {
	/** Maximum lines in one `edits[].newText`. */
	maxEditLines: number;
	/** Maximum lines in one `write` content. */
	maxWriteLines: number;
	/** A run of this many identical non-blank lines looks like corrupted output. */
	maxRepeatedLines: number;
}

export const DEFAULT_EDIT_GUARD_LIMITS: EditGuardLimits = {
	maxEditLines: 150,
	maxWriteLines: 400,
	maxRepeatedLines: 8,
};

function positiveInteger(value: unknown, fallback: number, min = 1): number {
	return typeof value === "number" && Number.isInteger(value) && value >= min ? value : fallback;
}

/**
 * Parse a raw edit-guard config object into limits. Missing, non-object or
 * invalid keys fall back to `DEFAULT_EDIT_GUARD_LIMITS` one key at a time.
 * The caller owns loading the JSON file; this stays pure.
 */
export function parseEditGuardLimits(raw: unknown): EditGuardLimits {
	const config = isRecord(raw) ? raw : {};
	return {
		maxEditLines: positiveInteger(config.maxEditLines, DEFAULT_EDIT_GUARD_LIMITS.maxEditLines),
		maxWriteLines: positiveInteger(config.maxWriteLines, DEFAULT_EDIT_GUARD_LIMITS.maxWriteLines),
		// A run of one line is any line, so `1` would block every call; it falls back like any other bad value.
		maxRepeatedLines: positiveInteger(config.maxRepeatedLines, DEFAULT_EDIT_GUARD_LIMITS.maxRepeatedLines, 2),
	};
}

const ALLOW: GuardVerdict = { ok: true };

const PREVIEW_LENGTH = 60;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMaybeJson(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

function singleNewText(value: unknown): string[] {
	return isRecord(value) && typeof value.newText === "string" ? [value.newText] : [];
}

/**
 * The replacement strings of an edit input. Accepts the normalized
 * `edits[]` array, a single edit object, a JSON-encoded `edits` string and the
 * legacy top-level `newText` shape.
 */
export function editNewTexts(input: unknown): string[] {
	if (!isRecord(input)) return [];
	const edits = parseMaybeJson(input.edits);
	if (Array.isArray(edits)) return edits.flatMap(singleNewText);
	const fromEdits = singleNewText(edits);
	if (fromEdits.length > 0) return fromEdits;
	return typeof input.newText === "string" ? [input.newText] : [];
}

/** The content string of a write input. */
export function writeContent(input: unknown): string | undefined {
	if (!isRecord(input) || typeof input.content !== "string") return undefined;
	return input.content;
}

/** Lines in `text`; a final newline ends the last line, it does not start another. */
export function countLines(text: string): number {
	if (text === "") return 0;
	const n = text.split("\n").length;
	return text.endsWith("\n") ? n - 1 : n;
}

export interface RepeatedRun {
	line: string;
	count: number;
}

/**
 * The longest run of identical non-blank lines, when it reaches `threshold`.
 * Indentation counts: nested closers (`</div>` at eight depths, an `end`
 * ladder) differ by it, while degenerate output repeats it too. Trailing
 * spaces and a CR do not count.
 */
export function longestRepeatedRun(text: string, threshold: number): RepeatedRun | undefined {
	if (threshold <= 1) return undefined;
	let previous: string | undefined;
	let count = 0;
	let best: RepeatedRun | undefined;
	for (const raw of text.split("\n")) {
		const key = raw.replace(/\s+$/, "");
		const line = key.trim();
		if (line === "") {
			previous = undefined;
			count = 0;
			continue;
		}
		if (key === previous) count += 1;
		else {
			previous = key;
			count = 1;
		}
		if (!best || count > best.count) best = { line, count };
	}
	return best && best.count >= threshold ? best : undefined;
}

function tooLong(kind: "edit" | "write", lines: number, limit: number, limits: EditGuardLimits): GuardVerdict {
	const retry =
		kind === "edit"
			? `Split the change into smaller edit calls, each with a newText of at most ${limit} lines.`
			: `Write a small skeleton first, then fill it in with smaller edit calls of at most ${limits.maxEditLines} lines each.`;
	return {
		ok: false,
		reason: `The edit guard blocked this call: one ${kind} replacement is ${lines} lines, above the ${limit}-line limit. ${retry}`,
	};
}

function repeated(kind: "edit" | "write", run: RepeatedRun): GuardVerdict {
	const preview = run.line.length > PREVIEW_LENGTH ? `${run.line.slice(0, PREVIEW_LENGTH - 3)}...` : run.line;
	return {
		ok: false,
		reason: `The edit guard blocked this call: one line repeats ${run.count} times in a row in this ${kind} ("${preview}"). That looks like corrupted output. Regenerate the change, split it into smaller edits, and retry.`,
	};
}

function checkText(kind: "edit" | "write", text: string, limit: number, limits: EditGuardLimits): GuardVerdict {
	const lines = countLines(text);
	if (lines > limit) return tooLong(kind, lines, limit, limits);
	const run = longestRepeatedRun(text, limits.maxRepeatedLines);
	if (run) return repeated(kind, run);
	return ALLOW;
}

/** Check every replacement of an edit call. A block stops the whole call. */
export function checkEditInput(input: unknown, limits: EditGuardLimits = DEFAULT_EDIT_GUARD_LIMITS): GuardVerdict {
	for (const text of editNewTexts(input)) {
		const verdict = checkText("edit", text, limits.maxEditLines, limits);
		if (!verdict.ok) return verdict;
	}
	return ALLOW;
}

/** Check the content of a write call. A block stops the whole call. */
export function checkWriteInput(input: unknown, limits: EditGuardLimits = DEFAULT_EDIT_GUARD_LIMITS): GuardVerdict {
	const content = writeContent(input);
	if (content === undefined) return ALLOW;
	return checkText("write", content, limits.maxWriteLines, limits);
}

/** The system-prompt guideline that tells the model the limits before it writes. */
export function guardGuideline(limits: EditGuardLimits = DEFAULT_EDIT_GUARD_LIMITS): string {
	return `Keep each edit small: one edit newText must be at most ${limits.maxEditLines} lines, and one write content at most ${limits.maxWriteLines} lines. When a change is larger, split it into several small edit calls; for a large new file, write a skeleton first and fill it with smaller edits. Keep output clean: a run of ${limits.maxRepeatedLines} identical lines in a row blocks the call.`;
}
