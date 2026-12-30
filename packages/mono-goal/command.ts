/**
 * command — pure parsing of the `/goal` arguments and the status wording.
 */

import { basename } from "node:path";
import { LIMITS } from "@hs1n/mono-desk-store";
import { type Criterion, parseInlineGoal } from "./criteria.js";

export const GOAL_USAGE =
	"Usage: /goal [--max N] [--max-attempts N] [--max-stale N] [--max-cost <usd>] [--no-stop-on-regression] [--workstream <name>] <title> [| <criterion>]... ; /goal [flags] --ticket <path> ; /goal resume <workstream> ; /goal off. A criterion that ends in check: `<cmd>` is decided by the command. A literal | goes inside backticks.";

/** The per-goal limits that flags can set. An absent one comes from the config. */
export interface GoalLimitFlags {
	maxTurns?: number;
	maxAttempts?: number;
	maxStaleRuns?: number;
	maxCostUsd?: number;
	/** `false` from `--no-stop-on-regression`; absent: from the config. */
	stopOnRegression?: boolean;
}

export type GoalCommand =
	| { kind: "status" }
	| { kind: "clear" }
	| { kind: "resume"; workstream: string }
	| ({ kind: "set"; title: string; criteria: Criterion[]; workstream?: string } & GoalLimitFlags)
	| ({ kind: "ticket"; path: string; workstream?: string } & GoalLimitFlags)
	| { kind: "error"; message: string };

/** The whole-number limit flags: their name, the limit field and the store cap. */
const WHOLE_FLAGS = {
	max: { field: "maxTurns", cap: LIMITS.maxTurns },
	"max-attempts": { field: "maxAttempts", cap: LIMITS.maxAttempts },
	"max-stale": { field: "maxStaleRuns", cap: LIMITS.maxStaleRuns },
} as const;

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

/** `name` cut to `max` UTF-16 units, as a store limit counts them, without splitting a surrogate pair. */
function cutName(name: string, max: number): string {
	let cut = "";
	for (const char of name) {
		if (cut.length + char.length > max) break;
		cut += char;
	}
	return cut;
}

/**
 * The default workstream of a goal: `<project>/<name>`, where `<project>` is a
 * slug of the folder name of `cwd`, so two projects do not share a name. A ticket
 * under `.scratch/<feature>/issues/` gives `<feature>/<NN>` as the name. Otherwise
 * a slug of the title, or `fallback` when the title has no letter or digit. A
 * folder with no letter or digit (`/`) gives no prefix.
 */
export function defaultWorkstream(cwd: string, title: string, fallback: string, ticketPath?: string): string {
	const project = slugify(basename(cwd));
	const ticket = ticketPath?.match(TICKET_PATH);
	const feature = ticket ? slugify(ticket[1]) : "";
	const name = ticket && feature ? `${feature}/${ticket[2]}` : slugify(title) || fallback;
	return cutName(project ? `${project}/${name}` : name, LIMITS.name);
}

export interface GoalSnapshot {
	text: string;
	maxTurns: number;
	continuations: number;
	/** `blocked`: only the user can change what is still open, so the loop waits for the user. */
	status: "active" | "blocked";
	/** Why the goal is blocked: the open criteria and their reasons. */
	blockedReason?: string;
	/** The desk workstream the goal is stored under. */
	workstream?: string;
	/** The cost added to the goal so far, in US dollars. */
	costUsed?: number;
	/** Absent: no cost limit. */
	maxCostUsd?: number;
	maxAttempts?: number;
	/** The continuations that named each criterion, by criterion id. */
	attempts?: Readonly<Record<string, number>>;
	/** The criteria that failed at the last full check. */
	failing?: readonly string[];
	/** The desk decision that the stopped goal waits on. */
	decisionId?: number;
}

/** A cost in US dollars: two decimals, or four below one cent. */
export function formatUsd(value: number): string {
	return `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;
}

/** The counters of a goal: continuations, cost and the attempts of each failing criterion. */
function counters(goal: GoalSnapshot): string {
	const parts = [`${goal.continuations}/${goal.maxTurns} continuations`];
	const cost = goal.costUsed ?? 0;
	if (goal.maxCostUsd !== undefined) parts.push(`cost ${formatUsd(cost)}/${formatUsd(goal.maxCostUsd)}`);
	else parts.push(cost > 0 ? `cost ${formatUsd(cost)}, no cost limit` : "no cost limit");
	const attempts = (goal.failing ?? []).map((id) => `${id} ${goal.attempts?.[id] ?? 0}/${goal.maxAttempts ?? 2}`);
	if (attempts.length > 0) parts.push(`attempts ${attempts.join(" ")}`);
	return parts.join(", ");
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
	const limits: GoalLimitFlags = {};
	const seen = new Set<string>();
	let ticket: string | undefined;
	let workstream: string | undefined;
	while (rest.startsWith("--")) {
		const flag = rest.match(/^--([^\s=]*)/)?.[1] ?? "";
		if (seen.has(flag)) return { kind: "error", message: `--${flag} is given twice. ${GOAL_USAGE}` };
		seen.add(flag);
		if (Object.hasOwn(WHOLE_FLAGS, flag) || flag === "max-cost") {
			const match = rest.slice(flag.length + 2).match(/^(?:=|\s+)(\S+)(?:\s+([\s\S]*))?$/);
			if (!match) return { kind: "error", message: `Invalid --${flag} value. ${GOAL_USAGE}` };
			const value = Number(match[1]);
			if (flag === "max-cost") {
				if (!/^\d*\.?\d+$/.test(match[1]) || !(value > 0) || value > LIMITS.maxCostUsd) {
					return {
						kind: "error",
						message: `--max-cost must be a number of US dollars above 0, at most ${LIMITS.maxCostUsd}. ${GOAL_USAGE}`,
					};
				}
				limits.maxCostUsd = value;
			} else {
				const { field, cap } = WHOLE_FLAGS[flag as keyof typeof WHOLE_FLAGS];
				if (!Number.isInteger(value) || value < 1 || value > cap) {
					return {
						kind: "error",
						message: `--${flag} must be a whole number from 1 to ${cap}. ${GOAL_USAGE}`,
					};
				}
				limits[field] = value;
			}
			rest = (match[2] ?? "").trim();
		} else if (flag === "no-stop-on-regression") {
			// A switch: it takes no value.
			const after = rest.slice(flag.length + 2);
			if (after && !/^\s/.test(after)) {
				return { kind: "error", message: `--${flag} takes no value. ${GOAL_USAGE}` };
			}
			limits.stopOnRegression = false;
			rest = after.trim();
		} else if (flag === "workstream") {
			// One token: a name with a space would be ambiguous with the goal title.
			const match = rest.match(/^--workstream(?:=|\s+)(\S+)(?:\s+([\s\S]*))?$/);
			if (!match || match[1].startsWith("--")) {
				return { kind: "error", message: `Missing workstream name. ${GOAL_USAGE}` };
			}
			if (match[1].length > LIMITS.name) {
				return { kind: "error", message: `The workstream name is longer than ${LIMITS.name} characters.` };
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
		return { kind: "ticket", path: ticket, workstream, ...limits };
	}
	if (!rest) return { kind: "error", message: `Missing goal text. ${GOAL_USAGE}` };
	const inline = parseInlineGoal(rest);
	if ("error" in inline) return { kind: "error", message: `${inline.error} ${GOAL_USAGE}` };
	return { kind: "set", title: inline.title, criteria: inline.criteria, workstream, ...limits };
}

/**
 * How to go on from a desk decision when no extension registered /desk: the
 * decision stays open, but only mono-desk can answer it. A resume keeps the
 * counters, so it continues with the same limits.
 */
export const withoutDeskNote = (workstream: string | undefined) =>
	`Run /goal resume ${workstream || "<workstream>"} to continue with the same limits, or /goal off to stop the goal`;

/** The status of a goal. `desk` is false when no extension registered /desk. */
export function describeGoal(goal: GoalSnapshot | null, desk = true): string {
	if (!goal) return `No active goal. ${GOAL_USAGE}`;
	const ws = goal.workstream ? `, workstream ${goal.workstream}` : "";
	if (goal.status === "blocked") {
		const waiting = goal.decisionId !== undefined ? `, waiting on desk decision #${goal.decisionId}` : "";
		const next =
			goal.decisionId === undefined
				? `Set the goal again after the fix, or run /goal resume ${goal.workstream || "<workstream>"}`
				: desk
					? `Answer desk decision #${goal.decisionId} with /desk`
					: withoutDeskNote(goal.workstream);
		return `Goal blocked (${counters(goal)}${ws})${waiting}, it needs the user: ${goal.blockedReason ?? "no reason recorded"}. ${next}: ${goal.text}`;
	}
	return `Goal (${counters(goal)}${ws}): ${goal.text}`;
}
