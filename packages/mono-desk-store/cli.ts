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

import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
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
import {
	type Decision,
	DeskError,
	type DeskNotifications,
	type DeskSession,
	type DeskStore,
	openDesk,
	RETENTION_DAYS,
	ROLE_PATTERN,
	type Workstream,
	type WorkstreamStatus,
} from "./store.js";
import { makeStyle, padVisible, type Style, wantsColor } from "./style.js";
import { clean } from "./text.js";

export interface CliIo {
	stdout: NodeJS.WritableStream;
	stderr: NodeJS.WritableStream;
	stdin: NodeJS.ReadableStream;
	env: NodeJS.ProcessEnv;
	now: () => Date;
	/** Resolves when `list --watch` should stop; default: SIGINT or SIGTERM. */
	stopSignal?: Promise<void>;
	/** Color the output; default: when stdout is a terminal (see `wantsColor`). */
	color?: boolean;
	/** The directory `desk open` defaults to; default: process.cwd(). */
	cwd?: () => string;
	/** Runs `tmux <args>` and returns its stdout; default: execFileSync, no shell. */
	runTmux?: (args: readonly string[]) => string;
}

export const USAGE = `usage: desk <command> [options]

  status [--tmux] [--notify [--triage-key D]]
                           counts for a status line; prints nothing when all clear.
                           --notify also shows new and overdue decisions in every tmux client, once
  list [--all] [--watch]   open decisions and live workstreams (--watch redraws on change)
  triage                   answer open decisions one by one
  add <question> [--option <text>]... [--context <text>] [--due <iso>] [--workstream <name>]
  ws <name> [--status active|waiting|blocked|done] [--next <text>] [--blocked-on <text>] [--owner <text>]
  sessions                 the Pi sessions on this machine, with role and status
  jump [<n>|<role>]        switch tmux to a session's pane (asks when no target is given)
  open [<role> [<dir>]]    start Pi as <role> in a new tmux window (asks when no role is given)
  wrap                     ask every running Pi session to record where its work stands, for tomorrow
  brief [--since <iso>] [--pause]
                           what changed since the last wrap-up, what waits, where each workstream stands
  prune [--days 30]        delete decided/withdrawn decisions and done workstreams unchanged that long
                           (also runs on its own, with 30 days, whenever a Pi session starts)
  setup [--yes] [--triage-key D] [--list-key W] [--jump-key S] [--open-key N] [--brief-key B] [--remove]
                           link desk into ~/.local/bin and add a managed block to your tmux config

  --db <path>              the desk file (default: $XDG_DATA_HOME/mono-desk/desk.db or ~/.local/share/...)`;

export { clean };

const PLAIN = makeStyle(false);

function styleFor(io: CliIo): Style {
	return io.color ? makeStyle(true) : PLAIN;
}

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

/**
 * The status-line text; empty when there is nothing to show. Numbers only. In
 * tmux each count is a badge with its own background, so it reads on any
 * status-line theme (tmux's default is green).
 */
export function formatStatus(counts: DeskCounts, tmux: boolean): string {
	const badge = (colors: string, text: string): string => (tmux ? `#[${colors},bold] ${text} #[default]` : text);
	const parts: string[] = [];
	if (counts.open > 0) parts.push(badge("fg=black,bg=yellow", `! ${counts.open} to decide`));
	if (counts.overdue > 0) parts.push(badge("fg=white,bg=red", `${counts.overdue} overdue`));
	if (counts.blocked > 0) parts.push(badge("fg=white,bg=magenta", `${counts.blocked} blocked`));
	return parts.join(tmux ? " " : " · ");
}

/**
 * Who raised a decision: the asking session's role while it is registered, else
 * its source tag. A Pi session id is never printed.
 */
function describeFrom(desk: DeskStore, source: string): string {
	const session = desk.sessionForSource(source);
	if (session) return session.role;
	return source.startsWith("pi:") ? "an ended Pi session" : clean(source);
}

/**
 * An open decision whose asking Pi session no longer runs. Its answer reaches
 * no one: a session watches only its own decisions, and only while it runs.
 */
function isOrphaned(desk: DeskStore, decision: Decision): boolean {
	return decision.status === "open" && decision.source.startsWith("pi:") && !desk.sessionForSource(decision.source);
}

function decisionMeta(desk: DeskStore, decision: Decision, now: Date, st: Style = PLAIN): string {
	const from = describeFrom(desk, decision.source) + (decision.requester ? ` (${clean(decision.requester)})` : "");
	const parts = [isOrphaned(desk, decision) ? st.red(from) : st.cyan(from)];
	if (decision.dueAt) {
		const due = `due ${shortDate(decision.dueAt)}`;
		parts.push(isOverdue(decision, now) ? st.red(st.bold(`${due} OVERDUE`)) : st.dim(due));
	}
	if (decision.workstream) parts.push(st.dim(clean(decision.workstream)));
	return parts.join(st.dim(" · "));
}

const WORKSTREAM_COLOR: Record<WorkstreamStatus, keyof Omit<Style, "enabled">> = {
	active: "green",
	waiting: "cyan",
	blocked: "red",
	done: "dim",
};

function workstreamLine(w: Workstream, st: Style = PLAIN): string {
	const status = st[WORKSTREAM_COLOR[w.status]](w.status.padEnd(7));
	const parts = [`${w.status === "blocked" ? st.bold(status) : status} ${st.bold(clean(w.name))}`];
	if (w.owner) parts.push(`${st.dim("owner:")} ${clean(w.owner)}`);
	if (w.next) parts.push(`${st.dim("next:")} ${clean(w.next)}`);
	if (w.blockedOn) parts.push(`${st.dim("waiting on:")} ${st.yellow(clean(w.blockedOn))}`);
	return `  ${parts.join(st.dim(" · "))}`;
}

export function formatList(desk: DeskStore, now: Date, all: boolean, st: Style = PLAIN): string {
	const decisions = desk.listDecisions(all ? "all" : "open");
	const workstreams = desk.listWorkstreams({ includeDone: all });
	const open = decisions.filter((d) => d.status === "open").length;
	const heading = (title: string, count: string): string => `${st.bold(title)} ${st.dim(`(${count})`)}`;
	const lines: string[] = [heading("Decisions", `${open} open`)];
	if (decisions.length === 0) lines.push(st.green("  nothing to decide ✓"));
	for (const d of decisions) {
		const mark = d.status === "open" ? st.yellow(st.bold("!")) : d.status === "decided" ? st.green("✓") : st.dim("-");
		const question = d.status === "open" ? st.bold(clean(d.question)) : st.dim(clean(d.question));
		lines.push(`  ${mark} ${st.dim(`#${d.id}`)}  ${question}`);
		lines.push(`       ${decisionMeta(desk, d, now, st)}`);
		if (d.status === "decided" && d.answer !== undefined) {
			const by = d.answeredBy === "agent" ? st.dim(" (recorded by an agent)") : "";
			lines.push(`       ${st.green(`→ ${clean(d.answer)}`)}${by}`);
		}
		if (d.status === "withdrawn" && d.withdrawnBy !== undefined) {
			const by = d.withdrawnBy === "agent" ? "an agent" : "the user";
			lines.push(`       ${st.dim(`(withdrawn by ${by})`)}`);
		}
	}
	lines.push("", heading("Workstreams", String(workstreams.length)));
	if (workstreams.length === 0) lines.push(st.dim("  none"));
	for (const w of workstreams) lines.push(workstreamLine(w, st));
	const sessions = desk.listSessions();
	lines.push("", heading("Sessions", String(sessions.length)));
	if (sessions.length === 0) lines.push(st.dim("  none"));
	for (const [i, session] of sessions.entries()) lines.push(sessionLine(desk, session, i + 1, st));
	return `${lines.join("\n")}\n`;
}

/** Open decisions `session` raised. */
function waitingOn(desk: DeskStore, session: DeskSession): number {
	return desk.listDecisions().filter((d) => d.source === `pi:${session.id}`).length;
}

function sessionLine(desk: DeskStore, session: DeskSession, n: number, st: Style = PLAIN): string {
	const waiting = waitingOn(desk, session);
	const status = session.status === "working" ? st.green(`● ${session.status}`) : st.dim(`○ ${session.status}`);
	const parts = [
		`${st.cyan(String(n).padStart(2))}  ${padVisible(st.bold(session.role), 12)} ${padVisible(status, 9)}`,
		padVisible(waiting > 0 ? st.yellow(st.bold(`! ${waiting} to decide`)) : "", 14),
	];
	if (session.cwd) parts.push(st.dim(clean(session.cwd)));
	if (!session.pane) parts.push(st.dim("(not in tmux)"));
	return parts.join(" ").trimEnd();
}

function defaultRunTmux(args: readonly string[]): string {
	return execFileSync("tmux", [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 });
}

/** Switch the tmux client to `pane`: its session, window and the pane itself. */
export function jumpToPane(pane: string, io: CliIo): void {
	const run = io.runTmux ?? defaultRunTmux;
	run(["switch-client", "-t", pane]);
	run(["select-window", "-t", pane]);
	run(["select-pane", "-t", pane]);
}

/** The session `target` names: a number from the list, or a role. */
function pickSession(sessions: readonly DeskSession[], target: string): DeskSession | undefined {
	if (/^\d+$/.test(target)) return sessions[Number(target) - 1];
	return sessions.find((s) => s.role.toLowerCase() === target.toLowerCase());
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WORKSTREAM_ORDER: Record<WorkstreamStatus, number> = { blocked: 0, waiting: 1, active: 2, done: 3 };

/**
 * The morning view: open decisions (overdue first, new ones tagged), what was
 * answered since, where each live workstream stands, and which sessions run.
 * `since` is the last wrap-up, else a day ago.
 */
export function formatBrief(desk: DeskStore, now: Date, since: string | undefined, st: Style = PLAIN): string {
	const from = since ?? new Date(now.getTime() - DAY_MS).toISOString();
	const heading = (title: string, count: number): string => `${st.bold(title)} ${st.dim(`(${count})`)}`;
	const lines: string[] = [
		`${st.bold("desk · brief")}  ${st.dim(since ? `since your wrap-up ${shortDate(since)}` : "the last 24 hours")}`,
		"",
	];
	const open = desk
		.listDecisions()
		.sort((a, b) => Number(isOverdue(b, now)) - Number(isOverdue(a, now)) || a.id - b.id);
	lines.push(heading("To decide", open.length));
	if (open.length === 0) lines.push(st.green("  nothing to decide ✓"));
	for (const d of open) {
		const tag = d.createdAt > from ? ` ${st.cyan("new")}` : "";
		lines.push(`  ${st.yellow(st.bold("!"))} ${st.dim(`#${d.id}`)}  ${st.bold(clean(d.question))}${tag}`);
		lines.push(`       ${decisionMeta(desk, d, now, st)}`);
	}
	const answered = desk.listDecisions("decided").filter((d) => d.updatedAt > from);
	if (answered.length > 0) {
		lines.push("", heading("Answered since", answered.length));
		for (const d of answered) {
			const by = d.answeredBy === "agent" ? st.dim(" (recorded by an agent)") : "";
			lines.push(
				`  ${st.green("✓")} ${st.dim(`#${d.id}`)}  ${clean(d.question)} ${st.green(`→ ${clean(d.answer ?? "")}`)}${by}`,
			);
		}
	}
	const workstreams = desk
		.listWorkstreams()
		.sort((a, b) => WORKSTREAM_ORDER[a.status] - WORKSTREAM_ORDER[b.status] || a.name.localeCompare(b.name));
	lines.push("", heading("Where you left off", workstreams.length));
	if (workstreams.length === 0)
		lines.push(st.dim("  no workstream recorded; /desk wrap records them at the end of a day"));
	for (const w of workstreams) {
		const stale = w.updatedAt < from ? st.dim(` (not updated since ${shortDate(w.updatedAt)})`) : "";
		lines.push(`${workstreamLine(w, st)}${stale}`);
	}
	const sessions = desk.listSessions();
	lines.push("", heading("Sessions", sessions.length));
	for (const [i, session] of sessions.entries()) lines.push(sessionLine(desk, session, i + 1, st));
	const running = new Set(sessions.map((s) => s.role.toLowerCase()));
	const toStart = workstreams.map((w) => w.name).filter((n) => ROLE_PATTERN.test(n) && !running.has(n.toLowerCase()));
	if (sessions.length === 0) lines.push(st.dim("  none running"));
	if (toStart.length > 0)
		lines.push(`  ${st.dim("start one with")} ${st.cyan("prefix + N")}${st.dim(":")} ${toStart.join(", ")}`);
	return `${lines.join("\n")}\n`;
}

/** How long a notice stays in the tmux status line. */
const NOTICE_MS = 8000;
const NOTICE_QUESTION_MAX = 80;

function shorten(text: string, max: number): string {
	const value = clean(text);
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * The tmux message for what `claimNotifications` handed out; empty when nothing.
 * Only who asked and the question: never the context, which may be sensitive and
 * a status line is seen by anyone looking at the screen. `#` is doubled because
 * tmux expands formats in a message.
 */
export function formatNotice(desk: DeskStore, notes: DeskNotifications, triageKey: string, now: Date): string {
	const who = (d: Decision): string =>
		describeFrom(desk, d.source) + (d.requester ? ` for ${clean(d.requester)}` : "");
	const parts: string[] = [];
	// A new decision can arrive already past due; say so, since it is not announced again.
	const lateFresh = notes.fresh.filter((d) => isOverdue(d, now)).length;
	const [first] = notes.fresh;
	if (notes.fresh.length === 1 && first) {
		const late = lateFresh > 0 ? " (overdue)" : "";
		parts.push(`! ${who(first)} asks: ${shorten(first.question, NOTICE_QUESTION_MAX)}${late}`);
	}
	if (notes.fresh.length > 1) {
		const askers = [...new Set(notes.fresh.map((d) => describeFrom(desk, d.source)))].join(", ");
		const late = lateFresh > 0 ? `, ${lateFresh} overdue` : "";
		parts.push(`! ${notes.fresh.length} new to decide (${askers}${late})`);
	}
	const [late] = notes.overdue;
	if (notes.overdue.length === 1 && late) parts.push(`overdue: ${shorten(late.question, NOTICE_QUESTION_MAX)}`);
	if (notes.overdue.length > 1) parts.push(`${notes.overdue.length} decisions overdue`);
	if (parts.length === 0) return "";
	return `${parts.join("  ·  ")}  ·  prefix + ${clean(triageKey)} to answer`.replace(/#/g, "##");
}

/** Announce new and overdue decisions in every attached tmux client. */
function notify(desk: DeskStore, io: CliIo, triageKey: string): void {
	if (!io.env.TMUX) return;
	const text = formatNotice(desk, desk.claimNotifications(), triageKey, io.now());
	if (!text) return;
	const run = io.runTmux ?? defaultRunTmux;
	const clients = run(["list-clients", "-F", "#{client_name}"])
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
	for (const client of clients) run(["display-message", "-c", client, "-d", String(NOTICE_MS), text]);
}

/** `~`, `~/x` and relative paths, against `cwd`. */
function expandDir(dir: string, cwd: string, home: string | undefined): string {
	if (home && (dir === "~" || dir.startsWith("~/"))) return resolve(home, dir.slice(2));
	return resolve(cwd, dir);
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/** `desk open`: start Pi as a role in a new tmux window, or go to it if it runs. */
async function open(desk: DeskStore, io: CliIo, args: readonly string[]): Promise<number> {
	if (!io.env.TMUX) {
		io.stderr.write("desk: open starts a tmux window; run it inside tmux\n");
		return 1;
	}
	const cwd = (io.cwd ?? (() => process.cwd()))();
	const home = io.env.HOME;
	const tilde = (path: string): string => (home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
	let role = args[0];
	let dir = args.length > 1 ? args.slice(1).join(" ") : undefined;
	if (role === undefined) {
		const st = styleFor(io);
		const running = desk.listSessions().map((s) => s.role);
		io.stdout.write(`${st.bold("desk · open")}  ${st.dim("a new Pi session in its own tmux window")}\n\n`);
		if (running.length > 0) io.stdout.write(`  ${st.dim("running:")} ${running.map((r) => st.bold(r)).join(", ")}\n`);
		io.stdout.write(`  ${st.dim("directory, if you give none:")} ${clean(tilde(cwd))}\n\n`);
		io.stdout.write(`${st.cyan("role")} [${st.cyan("dir")}] (${st.cyan("q")} quit) ${st.bold(">")} `);
		const reader = lineReader(io.stdin);
		let line: string | undefined;
		try {
			line = (await reader.read())?.trim();
		} finally {
			reader.close();
		}
		if (!line || line === "q") return 0;
		const [first, ...more] = line.split(/\s+/);
		role = first;
		dir = more.length > 0 ? more.join(" ") : undefined;
	}
	if (!ROLE_PATTERN.test(role)) {
		io.stderr.write(`desk: "${clean(role)}" is not a role: use 1-32 letters, digits, ".", "_" or "-"\n`);
		return 1;
	}
	const existing = desk.listSessions().find((s) => s.role.toLowerCase() === role.toLowerCase() && s.pane);
	if (existing?.pane) {
		// One window per role: opening it again goes to it.
		jumpToPane(existing.pane, io);
		return 0;
	}
	const target = expandDir(dir ?? cwd, cwd, home);
	if (!isDirectory(target)) {
		io.stderr.write(`desk: no such directory: ${clean(tilde(target))}\n`);
		return 1;
	}
	// Every value is its own argument; the role passes as an environment variable,
	// never inside the shell command tmux runs.
	(io.runTmux ?? defaultRunTmux)(["new-window", "-n", role, "-c", target, "-e", `PI_DESK_ROLE=${role}`, "pi"]);
	return 0;
}

/** `desk jump`: go to a session's pane. Returns the exit code. */
async function jump(desk: DeskStore, io: CliIo, target: string | undefined): Promise<number> {
	const sessions = desk.listSessions();
	if (sessions.length === 0) {
		io.stdout.write("No Pi session is running.\n");
		return 0;
	}
	let choice = target;
	if (choice === undefined) {
		const st = styleFor(io);
		io.stdout.write(`${st.bold("desk · jump")}  ${st.dim(`${sessions.length} sessions`)}\n\n`);
		for (const [i, session] of sessions.entries()) io.stdout.write(`${sessionLine(desk, session, i + 1, st)}\n`);
		io.stdout.write(`\ngo to (${st.cyan("number")} or ${st.cyan("role")} · ${st.cyan("q")} quit) ${st.bold(">")} `);
		const reader = lineReader(io.stdin);
		try {
			choice = (await reader.read())?.trim();
		} finally {
			reader.close();
		}
		if (!choice || choice === "q") return 0;
	}
	const session = pickSession(sessions, choice);
	if (!session) {
		io.stderr.write(`desk: no session "${clean(choice)}"\n`);
		return 1;
	}
	if (!session.pane) {
		io.stderr.write(`desk: ${session.role} does not run in tmux\n`);
		return 1;
	}
	if (!io.env.TMUX) {
		io.stderr.write(`desk: not inside tmux; ${session.role} is pane ${session.pane}\n`);
		return 1;
	}
	jumpToPane(session.pane, io);
	return 0;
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
	const st = styleFor(io);
	out(`${st.bold("desk · triage")}  ${st.dim(`${queue.length} to decide`)}\n`);
	let handled = 0;
	for (const [index, decision] of queue.entries()) {
		out(`\n${st.dim(`── ${index + 1} of ${queue.length} ${"─".repeat(30)}`)}\n`);
		out(`${st.yellow(st.bold("!"))} ${st.dim(`#${decision.id}`)}  ${st.bold(clean(decision.question))}\n`);
		out(`  ${decisionMeta(desk, decision, io.now(), st)}\n`);
		if (decision.context) out(`  ${st.dim("context:")} ${clean(decision.context)}\n`);
		if (isOrphaned(desk, decision)) {
			const reply = decision.requester ? `tell ${clean(decision.requester)} yourself` : "pass it on yourself";
			out(`  ${st.red(st.bold("the session that asked is not running: an answer here reaches no one"))}\n`);
			out(`  ${st.dim(`answer to keep a record and ${reply}, or w to withdraw`)}\n`);
		}
		decision.options.forEach((option, i) => {
			out(`  ${st.cyan(`${i + 1})`)} ${clean(option)}\n`);
		});
		const n = decision.options.length;
		const hint = n > 1 ? `${st.cyan(`1-${n}`)} or text` : n === 1 ? `${st.cyan("1")} or text` : "text";
		const asker = desk.sessionForSource(decision.source);
		const go = asker?.pane && io.env.TMUX ? ` · ${st.cyan("g")} go to ${asker.role}` : "";
		const keys = `${st.cyan("s")} skip · ${st.cyan("w")} withdraw${go} · ${st.cyan("q")} quit`;
		let done = false;
		while (!done) {
			out(`answer (${hint} · ${keys}) ${st.bold(">")} `);
			const line = await reader.read();
			if (line === undefined) {
				out("\n");
				return handled;
			}
			const input = line.trim();
			if (input === "") continue;
			if (input === "q") return handled;
			if (input === "s") break;
			if (input === "g" && go !== "" && asker?.pane) {
				jumpToPane(asker.pane, io);
				return handled;
			}
			try {
				if (input === "w") {
					desk.withdrawDecision(decision.id, "user");
					out(`  ${st.dim("– withdrawn")}\n`);
				} else {
					const pick = /^\d+$/.test(input) ? decision.options[Number(input) - 1] : undefined;
					if (/^\d+$/.test(input) && pick === undefined && decision.options.length > 0) {
						out(`  ${st.yellow(`pick 1-${decision.options.length}, or type an answer`)}\n`);
						continue;
					}
					const answer = pick ?? input;
					desk.answerDecision(decision.id, answer, "user");
					out(`  ${st.green(`→ ${clean(answer)}`)}\n`);
				}
				handled++;
			} catch (e) {
				// Another session answered or withdrew it while this one was open.
				if (!(e instanceof DeskError)) throw e;
				out(`  ${st.yellow(`skipped: ${clean(e.message)}`)}\n`);
			}
			done = true;
		}
	}
	out(`\n${st.green(`Done: ${handled} of ${queue.length} handled.`)}\n`);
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
	let drawn: string | undefined;
	while (!stopped) {
		try {
			const version = desk.dataVersion();
			const now = io.now();
			if (version !== seen || now.getTime() - drawnAt >= WATCH_REDRAW_MS) {
				const st = styleFor(io);
				const text = formatList(desk, now, all, st);
				seen = version;
				// Heartbeats change the version every few seconds; redraw only on a visible change.
				if (text !== drawn || now.getTime() - drawnAt >= WATCH_REDRAW_MS) {
					drawn = text;
					drawnAt = now.getTime();
					const at = now.toTimeString().slice(0, 8);
					io.stdout.write(`${CLEAR_SCREEN}${text}\n${st.dim(`watching · updated ${at} · ctrl-c to quit`)}\n`);
				}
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
		color: wantsColor(process.env, process.stdout.isTTY),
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
			const desk = await openDesk({ path, now: io.now });
			try {
				if (values.notify) {
					try {
						notify(desk, io, values["triage-key"] ?? "D");
					} catch {
						// A notice is a nicety; the counts below still show what waits.
					}
				}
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
				else io.stdout.write(formatList(desk, io.now(), values.all === true, styleFor(io)));
				return 0;
			case "triage":
				await triage(desk, io);
				return 0;
			case "sessions": {
				const sessions = desk.listSessions();
				if (sessions.length === 0) io.stdout.write("No Pi session is running.\n");
				for (const [i, session] of sessions.entries()) {
					io.stdout.write(`${sessionLine(desk, session, i + 1, styleFor(io))}\n`);
				}
				return 0;
			}
			case "jump":
				return await jump(desk, io, rest[0]);
			case "open":
				return await open(desk, io, rest);
			case "wrap": {
				const roles = desk.listSessions().map((s) => s.role);
				desk.setMark("wrap");
				io.stdout.write(
					roles.length > 0
						? `Asked ${roles.length} session(s) to wrap up: ${roles.join(", ")}. Tomorrow: desk brief (prefix + B).\n`
						: "No Pi session is running; marked the wrap-up, so desk brief starts from now.\n",
				);
				return 0;
			}
			case "brief": {
				const since = values.since ?? desk.getMark("wrap");
				if (values.since !== undefined && Number.isNaN(Date.parse(values.since))) {
					throw new DeskError("--since must be an ISO-8601 time");
				}
				io.stdout.write(formatBrief(desk, io.now(), since, styleFor(io)));
				if (values.pause) {
					io.stdout.write(`\n${styleFor(io).dim("press enter to close")}`);
					const reader = lineReader(io.stdin);
					try {
						await reader.read();
					} finally {
						reader.close();
					}
				}
				return 0;
			}
			case "prune": {
				const days = values.days === undefined ? RETENTION_DAYS : Number(values.days);
				const removed = desk.prune(days);
				io.stdout.write(
					`Removed ${removed.decisions} resolved decisions and ${removed.workstreams} done workstreams unchanged for ${days} day${days === 1 ? "" : "s"}.\n`,
				);
				return 0;
			}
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
		const plan = planSetup({
			env: io.env,
			triageKey: values["triage-key"],
			listKey: values["list-key"],
			jumpKey: values["jump-key"],
			openKey: values["open-key"],
			briefKey: values["brief-key"],
		});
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
			"jump-key": { type: "string" },
			"open-key": { type: "string" },
			notify: { type: "boolean" },
			days: { type: "string" },
			since: { type: "string" },
			pause: { type: "boolean" },
			"brief-key": { type: "string" },
			help: { type: "boolean", short: "h" },
		},
	});
}
