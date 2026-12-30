/**
 * command — pure parsing of the `/goal` arguments and the status wording.
 */

import { type Criterion, parseInlineGoal } from "./criteria.js";

export const GOAL_USAGE =
	"Usage: /goal [--max N] [--workstream <name>] <title> [| <criterion>]... ; /goal [--max N] [--workstream <name>] --ticket <path> ; /goal resume <workstream> ; /goal off. A criterion that ends in check: `<cmd>` is decided by the command. A literal | goes inside backticks.";

export type GoalCommand =
	| { kind: "status" }
	| { kind: "clear" }
	| { kind: "resume"; workstream: string }
	| { kind: "set"; title: string; criteria: Criterion[]; maxTurns?: number; workstream?: string }
	| { kind: "ticket"; path: string; maxTurns?: number; workstream?: string }
	| { kind: "error"; message: string };

/** Longest default workstream name made from a title, in characters. */
const SLUG_LIMIT = 60;

/** Lower-case letters and digits joined by `-`, at most `SLUG_LIMIT` characters; "" when none. */
export function slugify(text: string): string {
	const slug = text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "");
	// By code point, so a character outside the BMP is never split.
	return Array.from(slug).slice(0, SLUG_LIMIT).join("").replace(/-+$/, "");
}

/** A ticket path `.scratch/<feature>/issues/NN-<name>.md`. */
const TICKET_PATH = /(?:^|[\\/])\.scratch[\\/]([^\\/]+)[\\/]issues[\\/](\d+)-[^\\/]*\.md$/;

/**
 * The default workstream of a goal. A ticket under `.scratch/<feature>/issues/`
 * gives `<feature>/<NN>`. Otherwise a slug of the title, or `fallback` when the
 * title has no letter or digit.
 */
export function defaultWorkstream(title: string, fallback: string, ticketPath?: string): string {
	const ticket = ticketPath?.match(TICKET_PATH);
	if (ticket) {
		const feature = slugify(ticket[1]);
		if (feature) return `${feature}/${ticket[2]}`;
	}
	return slugify(title) || fallback;
}

export interface GoalSnapshot {
	text: string;
	maxTurns: number;
	continuations: number;
	/** `blocked`: only the user can change what is still open, so the loop waits for the user. */
	status: "active" | "exhausted" | "blocked";
	/** Why the goal is blocked: the open criteria and their reasons. */
	blockedReason?: string;
	/** The desk workstream the goal is stored under. */
	workstream?: string;
}

export function parseGoalCommand(args: string): GoalCommand {
	const trimmed = args.trim();
	if (!trimmed) return { kind: "status" };
	const lower = trimmed.toLowerCase();
	if (lower === "off" || lower === "clear" || lower === "none") return { kind: "clear" };
	// `resume` takes the rest of the line, so a goal title cannot start with the word "resume".
	if (/^resume(?:\s|$)/.test(lower)) {
		const workstream = trimmed.slice("resume".length).trim();
		if (!workstream) return { kind: "error", message: `Missing workstream after resume. ${GOAL_USAGE}` };
		return { kind: "resume", workstream };
	}

	// Flags come first, in any order. Text after them is the goal; a later `--word` is goal text.
	let rest = trimmed;
	let maxTurns: number | undefined;
	let ticket: string | undefined;
	let workstream: string | undefined;
	while (rest.startsWith("--")) {
		const flag = rest.match(/^--([^\s=]*)/)?.[1] ?? "";
		if (
			(flag === "max" && maxTurns !== undefined) ||
			(flag === "ticket" && ticket !== undefined) ||
			(flag === "workstream" && workstream !== undefined)
		) {
			return { kind: "error", message: `--${flag} is given twice. ${GOAL_USAGE}` };
		}
		if (flag === "max") {
			const match = rest.match(/^--max(?:=|\s+)(\S+)(?:\s+([\s\S]*))?$/);
			if (!match) return { kind: "error", message: `Invalid --max value. ${GOAL_USAGE}` };
			const value = Number(match[1]);
			if (!Number.isInteger(value) || value < 1) {
				return { kind: "error", message: `--max must be a positive integer. ${GOAL_USAGE}` };
			}
			maxTurns = value;
			rest = (match[2] ?? "").trim();
		} else if (flag === "workstream") {
			// One token: a name with a space would be ambiguous with the goal title.
			const match = rest.match(/^--workstream(?:=|\s+)(\S+)(?:\s+([\s\S]*))?$/);
			if (!match || match[1].startsWith("--")) {
				return { kind: "error", message: `Missing workstream name. ${GOAL_USAGE}` };
			}
			workstream = match[1];
			rest = (match[2] ?? "").trim();
		} else if (flag === "ticket") {
			// The path runs to the next ` --flag`, so a path with a space still works.
			const value = rest.replace(/^--ticket(?:=|\s+|$)/, "");
			const end = /^--\S/.test(value) ? 0 : value.search(/\s--\S/);
			ticket = (end < 0 ? value : value.slice(0, end)).trim();
			if (!ticket) return { kind: "error", message: `Missing ticket path. ${GOAL_USAGE}` };
			rest = end < 0 ? "" : value.slice(end).trim();
		} else {
			return { kind: "error", message: `Unknown flag --${flag}. ${GOAL_USAGE}` };
		}
	}
	if (ticket !== undefined) {
		if (rest)
			return { kind: "error", message: `Unexpected text after the flags of --ticket: ${rest}. ${GOAL_USAGE}` };
		return { kind: "ticket", path: ticket, maxTurns, workstream };
	}
	if (!rest) return { kind: "error", message: `Missing goal text. ${GOAL_USAGE}` };
	const inline = parseInlineGoal(rest);
	if ("error" in inline) return { kind: "error", message: `${inline.error} ${GOAL_USAGE}` };
	return { kind: "set", title: inline.title, criteria: inline.criteria, maxTurns, workstream };
}

export function describeGoal(goal: GoalSnapshot | null): string {
	if (!goal) return `No active goal. ${GOAL_USAGE}`;
	const on = goal.workstream ? ` (workstream ${goal.workstream})` : "";
	if (goal.status === "blocked") {
		return `Goal blocked${on}, it needs the user: ${goal.blockedReason ?? "no reason recorded"}. Set the goal again after the fix: ${goal.text}`;
	}
	if (goal.status === "exhausted") {
		const label = goal.maxTurns === 1 ? "continuation" : "continuations";
		return `Goal not met after ${goal.maxTurns} ${label}${on}: ${goal.text}`;
	}
	const ws = goal.workstream ? `, workstream ${goal.workstream}` : "";
	return `Goal (${goal.continuations}/${goal.maxTurns} continuations${ws}): ${goal.text}`;
}
