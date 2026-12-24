import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CliIo, clean, formatStatus, main } from "./cli.js";
import { openDesk } from "./index.js";

let dir: string;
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
			"#[fg=yellow,bold]! 2 to decide#[default] · #[fg=red,bold]1 overdue#[default] · 1 blocked\n",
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
		expect(io.out()).toContain("watching · ctrl-c to quit");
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
		expect(desk.listDecisions("withdrawn").map((d) => d.question)).toEqual(["Drop it?"]);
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
