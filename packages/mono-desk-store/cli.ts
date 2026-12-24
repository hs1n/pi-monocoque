/**
 * `desk`: the terminal front of the desk, for tmux. `status` feeds the status
 * line, `triage` runs in a popup, `list --watch` keeps a pane up to date, and
 * `add` / `ws` let a person write by hand.
 *
 * Desk text is written by agents and, through them, by other people. Every
 * string is passed through `clean()` before it reaches the terminal, so stored
 * escape sequences cannot move the cursor, retitle the window or hide text.
 * `status` prints only numbers, because tmux parses `#[...]` in its output.
 */

import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { defaultDeskPath } from "./paths.js";
import {
	applyRemove,
	applySetup,
	describeRemove,
	describeSetup,
	isUpToDate,
	planRemove,
	planSetup,
	reloadTmux,
} from "./setup.js";
import { type Decision, DeskError, type DeskStore, openDesk, type Workstream, type WorkstreamStatus } from "./store.js";
import { clean } from "./text.js";

export interface CliIo {
	stdout: NodeJS.WritableStream;
	stderr: NodeJS.WritableStream;
	stdin: NodeJS.ReadableStream;
	env: NodeJS.ProcessEnv;
	now: () => Date;
	/** Resolves when `list --watch` should stop; default: SIGINT or SIGTERM. */
	stopSignal?: Promise<void>;
}

export const USAGE = `usage: desk <command> [options]

  status [--tmux]          counts for a status line; prints nothing when all clear
  list [--all] [--watch]   open decisions and live workstreams (--watch redraws on change)
  triage                   answer open decisions one by one
  add <question> [--option <text>]... [--context <text>] [--due <iso>] [--workstream <name>]
  ws <name> [--status active|waiting|blocked|done] [--next <text>] [--blocked-on <text>] [--owner <text>]
  setup [--yes] [--triage-key D] [--list-key W] [--remove]
                           link desk into ~/.local/bin and add a managed block to your tmux config

  --db <path>              the desk file (default: $XDG_DATA_HOME/mono-desk/desk.db or ~/.local/share/...)`;

export { clean };

const WATCH_POLL_MS = 1000;
const WORKSTREAM_STATUSES: readonly WorkstreamStatus[] = ["active", "waiting", "blocked", "done"];

function isOverdue(decision: Decision, now: Date): boolean {
	return decision.status === "open" && decision.dueAt !== undefined && Date.parse(decision.dueAt) < now.getTime();
}

/** `MM-DD HH:MM` in local time, for a due date. */
function shortDate(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number): string => String(n).padStart(2, "0");
	return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface DeskCounts {
	open: number;
	overdue: number;
	blocked: number;
}

export function countDesk(desk: DeskStore, now: Date): DeskCounts {
	const open = desk.listDecisions();
	return {
		open: open.length,
		overdue: open.filter((d) => isOverdue(d, now)).length,
		blocked: desk.listWorkstreams().filter((w) => w.status === "blocked").length,
	};
}

/** The status-line text; empty when there is nothing to show. Numbers only. */
export function formatStatus(counts: DeskCounts, tmux: boolean): string {
	const style = (color: string, text: string): string => (tmux ? `#[fg=${color},bold]${text}#[default]` : text);
	const parts: string[] = [];
	if (counts.open > 0) parts.push(style("yellow", `! ${counts.open} to decide`));
	if (counts.overdue > 0) parts.push(style("red", `${counts.overdue} overdue`));
	if (counts.blocked > 0) parts.push(`${counts.blocked} blocked`);
	return parts.join(" · ");
}

function decisionMeta(decision: Decision, now: Date): string {
	const parts = [clean(decision.source)];
	if (decision.requester) parts[0] += ` (${clean(decision.requester)})`;
	if (decision.dueAt) parts.push(`due ${shortDate(decision.dueAt)}${isOverdue(decision, now) ? " OVERDUE" : ""}`);
	if (decision.workstream) parts.push(clean(decision.workstream));
	return parts.join(" · ");
}

function workstreamLine(w: Workstream): string {
	const parts = [`${w.status.padEnd(7)} ${clean(w.name)}`];
	if (w.owner) parts.push(`owner: ${clean(w.owner)}`);
	if (w.next) parts.push(`next: ${clean(w.next)}`);
	if (w.blockedOn) parts.push(`waiting on: ${clean(w.blockedOn)}`);
	return `  ${parts.join(" · ")}`;
}

export function formatList(desk: DeskStore, now: Date, all: boolean): string {
	const decisions = desk.listDecisions(all ? "all" : "open");
	const workstreams = desk.listWorkstreams({ includeDone: all });
	const lines: string[] = [`Decisions (${decisions.filter((d) => d.status === "open").length} open)`];
	if (decisions.length === 0) lines.push("  nothing to decide");
	for (const d of decisions) {
		const mark = d.status === "open" ? "!" : d.status === "decided" ? "✓" : "-";
		lines.push(`  ${mark} #${d.id}  ${clean(d.question)}`);
		lines.push(`       ${decisionMeta(d, now)}`);
		if (d.status === "decided" && d.answer !== undefined) {
			lines.push(`       → ${clean(d.answer)}${d.answeredBy === "agent" ? " (passed on by an agent)" : ""}`);
		}
	}
	lines.push("", `Workstreams (${workstreams.length})`);
	if (workstreams.length === 0) lines.push("  none");
	for (const w of workstreams) lines.push(workstreamLine(w));
	return `${lines.join("\n")}\n`;
}

interface LineReader {
	/** The next line; `undefined` once input ends. */
	read(): Promise<string | undefined>;
	/** Release stdin. Without it, a TTY keeps the process (and a tmux popup) alive after quitting. */
	close(): void;
}

function lineReader(stdin: NodeJS.ReadableStream): LineReader {
	const rl = createInterface({ input: stdin, terminal: false });
	const iterator = rl[Symbol.asyncIterator]();
	return {
		async read() {
			const next = await iterator.next();
			return next.done ? undefined : next.value;
		},
		close() {
			rl.close();
		},
	};
}

/** Walk the open decisions; returns how many were answered or withdrawn. */
export async function triage(desk: DeskStore, io: CliIo): Promise<number> {
	const queue = desk.listDecisions();
	const out = (text: string): void => {
		io.stdout.write(text);
	};
	if (queue.length === 0) {
		out("Nothing to decide.\n");
		return 0;
	}
	const reader = lineReader(io.stdin);
	try {
		return await triageQueue(desk, io, queue, reader, out);
	} finally {
		reader.close();
	}
}

async function triageQueue(
	desk: DeskStore,
	io: CliIo,
	queue: readonly Decision[],
	reader: LineReader,
	out: (text: string) => void,
): Promise<number> {
	let handled = 0;
	for (const [index, decision] of queue.entries()) {
		out(`\n[${index + 1}/${queue.length}] #${decision.id}  ${clean(decision.question)}\n`);
		out(`  ${decisionMeta(decision, io.now())}\n`);
		if (decision.context) out(`  context: ${clean(decision.context)}\n`);
		decision.options.forEach((option, i) => {
			out(`  ${i + 1}) ${clean(option)}\n`);
		});
		const hint = decision.options.length > 0 ? "number or text" : "text";
		let done = false;
		while (!done) {
			out(`answer (${hint} · s skip · w withdraw · q quit) > `);
			const line = await reader.read();
			if (line === undefined) {
				out("\n");
				return handled;
			}
			const input = line.trim();
			if (input === "") continue;
			if (input === "q") return handled;
			if (input === "s") break;
			try {
				if (input === "w") {
					desk.withdrawDecision(decision.id);
					out("  withdrawn\n");
				} else {
					const pick = /^\d+$/.test(input) ? decision.options[Number(input) - 1] : undefined;
					if (/^\d+$/.test(input) && pick === undefined && decision.options.length > 0) {
						out(`  pick 1-${decision.options.length}, or type an answer\n`);
						continue;
					}
					const answer = pick ?? input;
					desk.answerDecision(decision.id, answer, "user");
					out(`  → ${clean(answer)}\n`);
				}
				handled++;
			} catch (e) {
				// Another session answered or withdrew it while this one was open.
				if (!(e instanceof DeskError)) throw e;
				out(`  skipped: ${clean(e.message)}\n`);
			}
			done = true;
		}
	}
	out(`\nDone: ${handled} of ${queue.length} handled.\n`);
	return handled;
}

const CLEAR_SCREEN = "\u001b[2J\u001b[H";
/** Redraw at least this often, so OVERDUE marks appear as time passes. */
const WATCH_REDRAW_MS = 60_000;

async function watchList(desk: DeskStore, io: CliIo, all: boolean): Promise<void> {
	const stop =
		io.stopSignal ??
		new Promise<void>((resolve) => {
			process.once("SIGINT", () => resolve());
			process.once("SIGTERM", () => resolve());
		});
	let stopped = false;
	void stop.then(() => {
		stopped = true;
	});
	let seen: number | undefined;
	let drawnAt = 0;
	while (!stopped) {
		try {
			const version = desk.dataVersion();
			const now = io.now();
			if (version !== seen || now.getTime() - drawnAt >= WATCH_REDRAW_MS) {
				const text = formatList(desk, now, all);
				seen = version;
				drawnAt = now.getTime();
				io.stdout.write(`${CLEAR_SCREEN}${text}\nwatching · ctrl-c to quit\n`);
			}
		} catch (e) {
			// A writer can hold the lock past the busy timeout; try again on the next poll.
			if (!(e instanceof Error)) throw e;
			seen = undefined;
		}
		await Promise.race([stop, new Promise((resolve) => setTimeout(resolve, WATCH_POLL_MS))]);
	}
}

function defaultIo(): CliIo {
	return {
		stdout: process.stdout,
		stderr: process.stderr,
		stdin: process.stdin,
		env: process.env,
		now: () => new Date(),
	};
}

/** Run `desk` with `argv` (without node and script); resolves to the exit code. */
export async function main(argv: readonly string[], io: CliIo = defaultIo()): Promise<number> {
	let parsed: ReturnType<typeof parse>;
	try {
		parsed = parse(argv);
	} catch (e) {
		io.stderr.write(`desk: ${e instanceof Error ? e.message : String(e)}\n${USAGE}\n`);
		return 2;
	}
	const { values, positionals } = parsed;
	const [command, ...rest] = positionals;
	if (values.help || command === undefined || command === "help") {
		io.stdout.write(`${USAGE}\n`);
		return command === undefined && !values.help ? 2 : 0;
	}
	if (command === "setup") return runSetup(values, io);
	const path = values.db ?? defaultDeskPath(io.env);

	// The status line runs every few seconds: never create the file, never print an error there.
	if (command === "status") {
		if (!existsSync(path)) return 0;
		try {
			const desk = await openDesk({ path });
			try {
				const text = formatStatus(countDesk(desk, io.now()), values.tmux === true);
				if (text) io.stdout.write(`${text}\n`);
			} finally {
				desk.close();
			}
		} catch {
			io.stdout.write(values.tmux ? "#[fg=red]desk ?#[default]\n" : "desk ?\n");
		}
		return 0;
	}

	let desk: DeskStore;
	try {
		desk = await openDesk({ path, now: io.now });
	} catch (e) {
		io.stderr.write(`desk: ${e instanceof Error ? e.message : String(e)}\n`);
		return 1;
	}
	try {
		switch (command) {
			case "list":
				if (values.watch) await watchList(desk, io, values.all === true);
				else io.stdout.write(formatList(desk, io.now(), values.all === true));
				return 0;
			case "triage":
				await triage(desk, io);
				return 0;
			case "add": {
				const d = desk.addDecision({
					question: rest.join(" "),
					options: values.option,
					source: "cli",
					context: values.context,
					dueAt: values.due,
					workstream: values.workstream,
				});
				io.stdout.write(`added #${d.id}\n`);
				return 0;
			}
			case "ws": {
				const status = values.status;
				if (status !== undefined && !(WORKSTREAM_STATUSES as readonly string[]).includes(status)) {
					throw new DeskError(`--status must be one of ${WORKSTREAM_STATUSES.join(", ")}`);
				}
				const w = desk.upsertWorkstream(rest.join(" "), {
					status: status as WorkstreamStatus | undefined,
					next: values.next,
					blockedOn: values["blocked-on"],
					owner: values.owner,
				});
				io.stdout.write(`${workstreamLine(w).trim()}\n`);
				return 0;
			}
			default:
				io.stderr.write(`desk: unknown command "${clean(command)}"\n${USAGE}\n`);
				return 2;
		}
	} catch (e) {
		if (!(e instanceof DeskError)) throw e;
		io.stderr.write(`desk: ${clean(e.message)}\n`);
		return 1;
	} finally {
		desk.close();
	}
}

async function confirm(io: CliIo, question: string): Promise<boolean> {
	io.stdout.write(`${question} [y/N] `);
	const reader = lineReader(io.stdin);
	try {
		const line = await reader.read();
		return /^y(es)?$/i.test(line?.trim() ?? "");
	} finally {
		reader.close();
	}
}

/** `desk setup`: show what would change, ask, apply, reload tmux. */
async function runSetup(values: ReturnType<typeof parse>["values"], io: CliIo): Promise<number> {
	const say = (lines: readonly string[]): void => {
		io.stdout.write(`${lines.join("\n")}\n`);
	};
	try {
		if (values.remove) {
			const plan = planRemove({ env: io.env });
			say(describeRemove(plan));
			if (!plan.removeLink && !plan.removeBlock) return 0;
			if (!values.yes && !(await confirm(io, "Remove?"))) return 1;
			say(applyRemove(plan));
			if (plan.removeBlock) say([reloadTmux(plan.tmuxConf, io.env)]);
			return 0;
		}
		const plan = planSetup({ env: io.env, triageKey: values["triage-key"], listKey: values["list-key"] });
		say(describeSetup(plan));
		if (isUpToDate(plan)) return 0;
		if (!values.yes && !(await confirm(io, "Apply?"))) return 1;
		say(applySetup(plan));
		say([reloadTmux(plan.tmuxConf, io.env)]);
		return 0;
	} catch (e) {
		io.stderr.write(`desk setup: ${e instanceof Error ? e.message : String(e)}\n`);
		return 1;
	}
}

function parse(argv: readonly string[]) {
	return parseArgs({
		args: [...argv],
		allowPositionals: true,
		strict: true,
		options: {
			db: { type: "string" },
			tmux: { type: "boolean" },
			all: { type: "boolean" },
			watch: { type: "boolean" },
			option: { type: "string", multiple: true },
			context: { type: "string" },
			due: { type: "string" },
			workstream: { type: "string" },
			status: { type: "string" },
			next: { type: "string" },
			"blocked-on": { type: "string" },
			owner: { type: "string" },
			yes: { type: "boolean", short: "y" },
			remove: { type: "boolean" },
			"triage-key": { type: "string" },
			"list-key": { type: "string" },
			help: { type: "boolean", short: "h" },
		},
	});
}
