import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CliIo, clean, formatStatus, main } from "./cli.js";
import { openDesk } from "./index.js";

let dir: string;

/** `MM-DD HH:MM` in local time, as the CLI prints a date. */
function localShort(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number): string => String(n).padStart(2, "0");
	return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
let db: string;
const NOW = new Date("2026-01-10T12:00:00Z");

function makeIo(input = ""): CliIo & { out: () => string; err: () => string } {
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	let out = "";
	let err = "";
	stdout.on("data", (c: Buffer) => {
		out += c.toString();
	});
	stderr.on("data", (c: Buffer) => {
		err += c.toString();
	});
	const stdin = new PassThrough();
	stdin.end(input);
	return { stdout, stderr, stdin, env: {}, now: () => NOW, out: () => out, err: () => err };
}

async function run(args: string[], input = "") {
	const io = makeIo(input);
	const code = await main([...args, "--db", db], io);
	return { code, out: io.out(), err: io.err() };
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "desk-cli-"));
	db = join(dir, "desk.db");
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("clean", () => {
	it("removes escape sequences and controls, and drops hidden format characters", () => {
		expect(clean("a\u001b]0;pwned\u0007b\u001b[2Jc\r\nd \u202ee\u009bf")).toBe("a ]0;pwned b [2Jc d e f");
		expect(clean("ap\u200bpr\u00adove\u2060d\u061c")).toBe("approved");
		expect(clean("ok\u{E0049}\u{E0067}\uFE0F")).toBe("ok");
		expect(clean("one\u2028two\u2029three")).toBe("one two three");
		expect(clean("  plain   text ")).toBe("plain text");
	});
});

describe("status", () => {
	it("prints nothing and creates no file when there is no desk", async () => {
		const { code, out } = await run(["status"]);
		expect(code).toBe(0);
		expect(out).toBe("");
		const { existsSync } = await import("node:fs");
		expect(existsSync(db)).toBe(false);
	});

	it("counts open, overdue and blocked; tmux styles only the numbers", async () => {
		await run(["add", "late?", "--due", "2026-01-01T00:00:00Z"]);
		await run(["add", "later?", "--due", "2026-02-01T00:00:00Z"]);
		await run(["ws", "api", "--status", "blocked"]);
		expect((await run(["status"])).out).toBe("! 2 to decide · 1 overdue · 1 blocked\n");
		expect((await run(["status", "--tmux"])).out).toBe(
			"#[fg=black,bg=yellow,bold] ! 2 to decide #[default] #[fg=white,bg=red,bold] 1 overdue #[default] #[fg=white,bg=magenta,bold] 1 blocked #[default]\n",
		);
	});

	it("never puts desk text in the status line", async () => {
		await run(["add", "#[fg=red]#(rm -rf ~)"]);
		expect((await run(["status", "--tmux"])).out).not.toContain("rm");
		expect(formatStatus({ open: 0, overdue: 0, blocked: 0 }, true)).toBe("");
	});

	it("shows a marker, not an error, when the file is unreadable", async () => {
		const { writeFileSync } = await import("node:fs");
		writeFileSync(db, "not a database");
		const { code, out, err } = await run(["status", "--tmux"]);
		expect({ code, out, err }).toEqual({ code: 0, out: "#[fg=red]desk ?#[default]\n", err: "" });
	});
});

describe("list", () => {
	it("lists open decisions and live workstreams, cleaned", async () => {
		await run(["add", "Pick\u001b[31m a DB", "--option", "A", "--workstream", "api"]);
		await run(["ws", "api", "--next", "design", "--owner", "me"]);
		await run(["ws", "old", "--status", "done"]);
		const { out } = await run(["list"]);
		expect(out).toContain("Decisions (1 open)\n  ! #1  Pick [31m a DB\n       cli · api\n");
		expect(out).toContain("Workstreams (1)\n  active  api · owner: me · next: design\n");
		expect(out).not.toContain("\u001b");
		expect((await run(["list", "--all"])).out).toContain("done    old");
		const desk = await openDesk({ path: db });
		desk.withdrawDecision(1, "agent");
		desk.close();
		expect((await run(["list", "--all"])).out).toContain("(withdrawn by an agent)");
	});

	it("redraws in watch mode until stopped", async () => {
		const io = makeIo();
		let stop: () => void = () => {};
		io.stopSignal = new Promise<void>((resolve) => {
			stop = resolve;
		});
		const running = main(["list", "--watch", "--db", db], io);
		await new Promise((r) => setTimeout(r, 50));
		stop();
		expect(await running).toBe(0);
		expect(io.out()).toContain("\u001b[2J\u001b[HDecisions (0 open)");
		expect(io.out()).toMatch(/watching · updated \d\d:\d\d:\d\d · ctrl-c to quit/);
	});

	it("redraws once a minute even without writes, so overdue marks appear", async () => {
		await run(["add", "late?", "--due", "2026-01-10T12:00:30Z"]);
		const io = makeIo();
		let clock = NOW.getTime();
		io.now = () => new Date(clock);
		let stop: () => void = () => {};
		io.stopSignal = new Promise<void>((resolve) => {
			stop = resolve;
		});
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const running = main(["list", "--watch", "--db", db], io);
		await vi.advanceTimersByTimeAsync(1000);
		expect(io.out()).not.toContain("OVERDUE");
		clock += 61_000;
		await vi.advanceTimersByTimeAsync(1000);
		stop();
		vi.useRealTimers();
		await running;
		expect(io.out()).toContain("OVERDUE");
	});
});

describe("triage", () => {
	it("answers by number or text, skips, withdraws, and records the user", async () => {
		await run(["add", "DB?", "--option", "Postgres", "--option", "SQLite"]);
		await run(["add", "Name?"]);
		await run(["add", "Drop it?"]);
		await run(["add", "Later?"]);
		const { out } = await run(["triage"], "9\n\n2\nwidget\nw\ns\n");
		expect(out).toContain("pick 1-2, or type an answer");
		expect(out).toContain("Done: 3 of 4 handled.");
		const desk = await openDesk({ path: db });
		expect(desk.listDecisions("decided").map((d) => [d.answer, d.answeredBy])).toEqual([
			["SQLite", "user"],
			["widget", "user"],
		]);
		expect(desk.listDecisions("withdrawn").map((d) => [d.question, d.withdrawnBy])).toEqual([["Drop it?", "user"]]);
		expect(desk.listDecisions().map((d) => d.question)).toEqual(["Later?"]);
		desk.close();
	});

	it("stops on q or at end of input, and skips one answered elsewhere", async () => {
		await run(["add", "one?"]);
		await run(["add", "two?"]);
		expect((await run(["triage"], "q\n")).out).not.toContain("Done:");
		const other = await openDesk({ path: db });
		const io = makeIo();
		const stdin = new PassThrough();
		io.stdin = stdin;
		const triaging = main(["triage", "--db", db], io);
		while (!io.out().includes("answer (")) await new Promise((r) => setTimeout(r, 5));
		other.answerDecision(1, "no", "agent");
		stdin.end("yes\n");
		await triaging;
		other.close();
		expect(io.out()).toContain("skipped: decision #1 is decided, not open");
		expect((await run(["triage"], "")).out).not.toContain("Done:");
	});

	it("releases stdin when it quits, so a popup closes", async () => {
		await run(["add", "one?"]);
		const io = makeIo();
		const stdin = new PassThrough();
		io.stdin = stdin;
		const triaging = main(["triage", "--db", db], io);
		stdin.write("q\n");
		expect(await triaging).toBe(0);
		expect(stdin.listenerCount("data")).toBe(0);
		expect(stdin.isPaused()).toBe(true);
	});

	it("says so when there is nothing to decide", async () => {
		expect((await run(["triage"])).out).toBe("Nothing to decide.\n");
	});
});

describe("sessions and jump", () => {
	async function withSessions() {
		const desk = await openDesk({ path: db, now: () => NOW });
		desk.registerSession({ id: "a", role: "front", status: "idle", cwd: "/w/crm", pane: "%0" });
		desk.registerSession({ id: "b", role: "api", status: "working", cwd: "/w/api", pane: "%1" });
		desk.registerSession({ id: "c", role: "batch", status: "idle" });
		desk.addDecision({ question: "Ship?", source: "pi:a" });
		desk.close();
	}

	function tmuxIo(input: string, inTmux = true) {
		const io = makeIo(input);
		io.env = inTmux ? { TMUX: "/tmp/tmux-0/default,1,0" } : {};
		const calls: string[][] = [];
		io.runTmux = (args) => {
			calls.push([...args]);
			return args[0] === "list-clients" ? "/dev/pts/1\n/dev/pts/2\n" : "";
		};
		return { io, calls };
	}

	it("opens a role in a new tmux window, with the role as an env var and not in the command", async () => {
		const work = join(dir, "work");
		mkdirSync(join(work, "api"), { recursive: true });
		const { io, calls } = tmuxIo("");
		io.cwd = () => work;
		expect(await main(["open", "api", "api", "--db", db], io)).toBe(0);
		expect(calls).toEqual([["new-window", "-n", "api", "-c", join(work, "api"), "-e", "PI_DESK_ROLE=api", "pi"]]);
	});

	it("asks for a role and directory, defaulting to where the popup started", async () => {
		await withSessions();
		const { io, calls } = tmuxIo("review\n");
		io.cwd = () => dir;
		expect(await main(["open", "--db", db], io)).toBe(0);
		expect(io.out()).toContain("desk · open");
		expect(io.out()).toContain("running: api, batch, front");
		expect(calls).toEqual([["new-window", "-n", "review", "-c", dir, "-e", "PI_DESK_ROLE=review", "pi"]]);
	});

	it("goes to a role that already runs instead of opening it twice", async () => {
		await withSessions();
		const { io, calls } = tmuxIo("");
		expect(await main(["open", "API", "--db", db], io)).toBe(0);
		expect(calls).toEqual([
			["switch-client", "-t", "%1"],
			["select-window", "-t", "%1"],
			["select-pane", "-t", "%1"],
		]);
	});

	it("refuses a bad role, a missing directory, and running outside tmux", async () => {
		const bad = tmuxIo("");
		expect(await main(["open", "a;rm -rf ~", "--db", db], bad.io)).toBe(1);
		expect(bad.io.err()).toContain("is not a role");
		const missing = tmuxIo("");
		missing.io.cwd = () => dir;
		expect(await main(["open", "api", "nope", "--db", db], missing.io)).toBe(1);
		expect(missing.io.err()).toContain("no such directory");
		const outside = tmuxIo("", false);
		expect(await main(["open", "api", "--db", db], outside.io)).toBe(1);
		expect([...bad.calls, ...missing.calls, ...outside.calls]).toEqual([]);
	});

	it("announces a new decision once, in every client, without its context", async () => {
		await withSessions();
		const desk = await openDesk({ path: db, now: () => NOW });
		desk.addDecision({ question: "Use #{pane_id}?", context: "secret plan", source: "pi:b", requester: "Alice" });
		desk.close();
		const first = tmuxIo("");
		expect(await main(["status", "--tmux", "--notify", "--triage-key", "M-d", "--db", db], first.io)).toBe(0);
		const notices = first.calls.filter((c) => c[0] === "display-message");
		expect(notices.map((c) => c[2])).toEqual(["/dev/pts/1", "/dev/pts/2"]);
		expect(notices[0].at(-1)).toBe("! 2 new to decide (front, api)  ·  prefix + M-d to answer");
		expect(first.io.out()).toContain("! 2 to decide");
		const again = tmuxIo("");
		await main(["status", "--tmux", "--notify", "--db", db], again.io);
		expect(again.calls).toEqual([]);
		const single = await openDesk({ path: db, now: () => NOW });
		single.addDecision({ question: "Use #{pane_id}?", context: "secret plan", source: "pi:b", requester: "Alice" });
		single.close();
		const one = tmuxIo("");
		await main(["status", "--tmux", "--notify", "--db", db], one.io);
		const text = one.calls.find((c) => c[0] === "display-message")?.at(-1);
		expect(text).toBe("! api for Alice asks: Use ##{pane_id}?  ·  prefix + D to answer");
		expect(text).not.toContain("secret");
	});

	it("announces a decision again when it turns overdue, and stays quiet outside tmux", async () => {
		const desk = await openDesk({ path: db, now: () => NOW });
		desk.addDecision({ question: "Renew the cert?", source: "cli", dueAt: "2026-01-10T13:00:00Z" });
		desk.close();
		const outside = tmuxIo("", false);
		await main(["status", "--tmux", "--notify", "--db", db], outside.io);
		expect(outside.calls).toEqual([]);
		await main(["status", "--tmux", "--notify", "--db", db], tmuxIo("").io);
		const later = tmuxIo("");
		later.io.now = () => new Date("2026-01-10T14:00:00Z");
		await main(["status", "--tmux", "--notify", "--db", db], later.io);
		expect(later.calls.find((c) => c[0] === "display-message")?.at(-1)).toBe(
			"overdue: Renew the cert?  ·  prefix + D to answer",
		);
	});

	it("marks a new decision that arrives already overdue", async () => {
		const desk = await openDesk({ path: db, now: () => NOW });
		desk.addDecision({ question: "Late?", source: "cli", dueAt: "2026-01-09T00:00:00Z" });
		desk.close();
		const { io, calls } = tmuxIo("");
		await main(["status", "--tmux", "--notify", "--db", db], io);
		expect(calls.find((c) => c[0] === "display-message")?.at(-1)).toBe(
			"! cli asks: Late? (overdue)  ·  prefix + D to answer",
		);
	});

	it("warns in triage when the asking session is gone, and names who to tell", async () => {
		await withSessions();
		const desk = await openDesk({ path: db, now: () => NOW });
		desk.addDecision({ question: "Orphan?", source: "pi:gone", requester: "Alice" });
		desk.close();
		const { out } = await run(["triage"], "s\ns\n");
		const [live, orphan] = out.split("Orphan?");
		expect(live).not.toContain("not running");
		expect(orphan).toContain("the session that asked is not running: an answer here reaches no one");
		expect(orphan).toContain("tell Alice yourself, or w to withdraw");
	});

	it("prunes on request", async () => {
		await run(["add", "Q?"]);
		expect((await run(["prune", "--days", "1"])).out).toBe(
			"Removed 0 resolved decisions and 0 done workstreams unchanged for 1 day.\n",
		);
		const bad = await run(["prune", "--days", "x"]);
		expect(bad.code).toBe(1);
		expect(bad.err).toContain("days must be");
	});

	it("marks a wrap-up and names the sessions it reaches", async () => {
		expect((await run(["wrap"])).out).toBe(
			"No Pi session is running; marked the wrap-up, so desk brief starts from now.\n",
		);
		await withSessions();
		expect((await run(["wrap"])).out).toBe(
			"Asked 3 session(s) to wrap up: api, batch, front. Tomorrow: desk brief (prefix + B).\n",
		);
		const desk = await openDesk({ path: db });
		expect(desk.getMark("wrap")).toBe(NOW.toISOString());
		desk.close();
	});

	it("briefs what changed since the wrap-up: overdue first, new tagged, answers, workstreams, who to start", async () => {
		const at = (iso: string) => openDesk({ path: db, now: () => new Date(iso) });
		let desk = await at("2026-01-09T10:00:00Z");
		const old = desk.addDecision({ question: "Old one?", source: "cli" });
		desk.addDecision({ question: "Late?", source: "cli", dueAt: "2026-01-09T12:00:00Z" });
		desk.upsertWorkstream("api", { status: "active", next: "write migrations" });
		desk.upsertWorkstream("crm", { status: "blocked", blockedOn: "Bob" });
		desk.upsertWorkstream("quiet", { status: "waiting" });
		desk.close();
		desk = await at("2026-01-09T10:05:00Z");
		desk.setMark("wrap");
		desk.close();
		desk = await at("2026-01-10T08:00:00Z");
		desk.addDecision({ question: "Overnight?", source: "cli" });
		desk.answerDecision(old.id, "yes", "agent");
		desk.upsertWorkstream("api", { next: "run the migrations" });
		desk.upsertWorkstream("crm", { next: "ping Bob" });
		desk.close();
		const { out } = await run(["brief"]);
		expect(out).toBe(
			[
				"desk · brief  since your wrap-up " + localShort("2026-01-09T10:05:00Z"),
				"",
				"To decide (2)",
				"  ! #2  Late?",
				"       cli · due " + localShort("2026-01-09T12:00:00Z") + " OVERDUE",
				"  ! #3  Overnight? new",
				"       cli",
				"",
				"Answered since (1)",
				"  ✓ #1  Old one? → yes (recorded by an agent)",
				"",
				"Where you left off (3)",
				"  blocked crm · next: ping Bob · waiting on: Bob",
				"  waiting quiet (not updated since " + localShort("2026-01-09T10:00:00Z") + ")",
				"  active  api · next: run the migrations",
				"",
				"Sessions (0)",
				"  none running",
				"  start one with prefix + N: crm, quiet, api",
				"",
			].join("\n"),
		);
	});

	it("briefs from --since or the last day, refuses a bad time, and pauses for enter", async () => {
		expect((await run(["brief"])).out).toContain("the last 24 hours");
		expect((await run(["brief", "--since", "2026-01-01T00:00:00Z"])).out).toContain("since your wrap-up");
		const bad = await run(["brief", "--since", "soon"]);
		expect(bad.code).toBe(1);
		expect(bad.err).toContain("--since must be");
		const paused = await run(["brief", "--pause"], "\n");
		expect(paused.out.trimEnd().endsWith("press enter to close")).toBe(true);
	});

	it("still prints the counts when a notice fails", async () => {
		await withSessions();
		const { io } = tmuxIo("");
		io.runTmux = () => {
			throw new Error("no server");
		};
		expect(await main(["status", "--tmux", "--notify", "--db", db], io)).toBe(0);
		expect(io.out()).toContain("! 1 to decide");
	});

	it("lists sessions with role, status and what they wait on", async () => {
		await withSessions();
		const { out } = await run(["sessions"]);
		expect(out).toBe(
			[
				" 1  api          ● working                /w/api",
				" 2  batch        ○ idle                   (not in tmux)",
				" 3  front        ○ idle    ! 1 to decide  /w/crm",
				"",
			].join("\n"),
		);
		expect((await run(["list"])).out).toContain("Sessions (3)");
	});

	it("names the asking session by role and never prints a session id", async () => {
		await withSessions();
		await run(["add", "From the CLI?"]);
		const out = (await run(["list"])).out;
		expect(out).toContain("  ! #1  Ship?\n       front\n");
		expect(out).toContain("       cli\n");
		const desk = await openDesk({ path: db, now: () => NOW });
		desk.removeSession("a");
		desk.close();
		expect((await run(["list"])).out).toContain("an ended Pi session");
		expect((await run(["list"])).out).not.toContain("pi:a");
	});

	it("jumps by number, by role, or after asking", async () => {
		await withSessions();
		for (const [args, input] of [
			[["jump", "1"], ""],
			[["jump", "API"], ""],
			[["jump"], "api\n"],
		] as const) {
			const { io, calls } = tmuxIo(input);
			expect(await main([...args, "--db", db], io)).toBe(0);
			expect(calls).toEqual([
				["switch-client", "-t", "%1"],
				["select-window", "-t", "%1"],
				["select-pane", "-t", "%1"],
			]);
		}
	});

	it("refuses an unknown target, a session outside tmux, and running outside tmux", async () => {
		await withSessions();
		const unknown = tmuxIo("");
		expect(await main(["jump", "nope", "--db", db], unknown.io)).toBe(1);
		expect(unknown.io.err()).toContain('no session "nope"');
		const notTmux = tmuxIo("");
		expect(await main(["jump", "batch", "--db", db], notTmux.io)).toBe(1);
		expect(notTmux.io.err()).toContain("batch does not run in tmux");
		const outside = tmuxIo("", false);
		expect(await main(["jump", "api", "--db", db], outside.io)).toBe(1);
		expect(outside.io.err()).toContain("not inside tmux; api is pane %1");
		expect([unknown, notTmux, outside].every((t) => t.calls.length === 0)).toBe(true);
	});

	it("jumps from triage to the session that asked", async () => {
		await withSessions();
		const { io, calls } = tmuxIo("g\n");
		await main(["triage", "--db", db], io);
		expect(io.out()).toContain("g go to front");
		expect(calls[0]).toEqual(["switch-client", "-t", "%0"]);
		const desk = await openDesk({ path: db });
		expect(desk.listDecisions()).toHaveLength(1);
		desk.close();
	});

	it("offers no jump outside tmux", async () => {
		await withSessions();
		const { io } = tmuxIo("q\n", false);
		await main(["triage", "--db", db], io);
		expect(io.out()).not.toContain("go to");
	});
});

describe("color", () => {
	it("is off for pipes and tests, and never wraps desk text in anything but its own escapes", async () => {
		await run(["add", "Pick\u001b[31m a DB", "--option", "A", "--due", "2026-01-01T00:00:00Z"]);
		await run(["ws", "api", "--status", "blocked", "--blocked-on", "Bob"]);
		expect((await run(["list"])).out).not.toContain("\u001b");
		const io = makeIo();
		io.color = true;
		await main(["list", "--db", db], io);
		const out = io.out();
		expect(out).toContain("\u001b[1mDecisions\u001b[22m");
		expect(out).toContain("\u001b[33m\u001b[1m!\u001b[22m\u001b[39m");
		expect(out).toContain("\u001b[31m\u001b[1mdue");
		expect(out).toContain("\u001b[31mblocked");
		// The ESC from the stored question is gone; only SGR escapes from the style remain.
		expect(out.replace(/\u001b\[\d+m/g, "")).not.toContain("\u001b");
		expect(out.replace(/\u001b\[\d+m/g, "")).toContain("Pick [31m a DB");
	});

	it("follows NO_COLOR and FORCE_COLOR", async () => {
		const { wantsColor } = await import("./style.js");
		expect(wantsColor({}, true)).toBe(true);
		expect(wantsColor({}, false)).toBe(false);
		expect(wantsColor({ NO_COLOR: "1" }, true)).toBe(false);
		expect(wantsColor({ NO_COLOR: "" }, true)).toBe(true);
		expect(wantsColor({ FORCE_COLOR: "1" }, false)).toBe(true);
		expect(wantsColor({ FORCE_COLOR: "0" }, true)).toBe(true);
		expect(wantsColor({ FORCE_COLOR: "0", NO_COLOR: "1" }, true)).toBe(false);
	});

	it("pads by visible width", async () => {
		const { makeStyle, padVisible } = await import("./style.js");
		expect(padVisible(makeStyle(true).bold("ab"), 4)).toBe("\u001b[1mab\u001b[22m  ");
	});
});

describe("errors", () => {
	it("reports usage, bad input and unknown commands with exit codes", async () => {
		expect((await run([])).code).toBe(2);
		expect((await run(["--help"])).code).toBe(0);
		expect((await run(["--nope"])).code).toBe(2);
		expect(await run(["nope"])).toMatchObject({ code: 2, err: expect.stringContaining('unknown command "nope"') });
		expect(await run(["add"])).toMatchObject({ code: 1, err: "desk: question is empty\n" });
		expect(await run(["ws", "x", "--status", "paused"])).toMatchObject({
			code: 1,
			err: expect.stringContaining("--status must be one of"),
		});
	});
});
