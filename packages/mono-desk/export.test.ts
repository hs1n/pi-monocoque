import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type DeskStore, openDesk } from "@hs1n/mono-desk-store";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_NAME } from "./command.js";
import { fenced, slug } from "./export.js";
import extension from "./index.js";
import { __resetDesk } from "./watcher.js";

let dir: string;
let path: string;
let desk: DeskStore;

function setup() {
	const { pi, captured } = createMockPi();
	extension(pi);
	const command = captured.commands.get(COMMAND_NAME);
	if (!command) throw new Error("not registered");
	const ctx = createMockCtx({ hasUI: true, sessionId: "me", cwd: dir });
	const run = async (args: string) => {
		vi.mocked(ctx.ui.notify).mockClear();
		await command.handler(args, ctx as never);
		return vi.mocked(ctx.ui.notify).mock.calls.map((c): [string, unknown] => [String(c[0]), c[1]]);
	};
	return { pi, run };
}

/** The file path in the notice `Exported … to <path>.` */
function written(notice: string): string {
	const match = / to (.+)\.$/.exec(notice);
	if (!match) throw new Error(`no path in ${notice}`);
	return match[1];
}

beforeEach(async () => {
	dir = mkdtempSync(join(homedir(), "mono-desk-export-"));
	path = join(dir, "data", "desk.db");
	await __resetDesk(path);
	desk = await openDesk({ path });
	desk.upsertWorkstream("payments", { status: "active", next: "wire the refund API" });
	desk.upsertWorkstream("search", { status: "blocked", blockedOn: "index rebuild" });
	const d = desk.addDecision({
		question: "Which gateway?",
		options: ["Stripe", "Adyen"],
		source: "pi:secret-session-id",
		context: "Fees differ.",
		workstream: "payments",
		recommended: "Stripe",
	});
	desk.answerDecision(d.id, "Stripe", "user");
	desk.addDecision({ question: "Reindex now?", source: "cli", requester: "ops", workstream: "search" });
});

afterEach(async () => {
	desk.close();
	await __resetDesk();
	rmSync(dir, { recursive: true, force: true });
});

describe("/desk export", () => {
	it("writes one workstream with its log and its decisions, and nothing reaches the agent", async () => {
		const { pi, run } = setup();
		const [[notice, level]] = await run("export payments");
		expect(level).toBe("info");
		expect(notice).toMatch(/^Exported 1 workstream, 1 decision to /);
		const file = written(notice);
		expect(file.startsWith(join(dir, "desk-export-payments-"))).toBe(true);
		const text = readFileSync(file, "utf8");
		expect(text).toContain('# Desk export: workstream "payments"');
		expect(text).toContain("- Status: active");
		expect(text).toContain("```text\nwire the refund API\n```");
		expect(text).toContain("### Event log");
		expect(text).toContain("created as active");
		expect(text).toContain("#### Decision #1 (decided)");
		expect(text).toContain("- Answered by: user, at ");
		expect(text).toContain("- Recommended: option 1");
		expect(text).toContain("**Option 2**\n\n```text\nAdyen\n```");
		expect(text).toContain("**Answer**\n\n```text\nStripe\n```");
		expect(text).toContain("- Asked by: an ended session");
		expect(text).not.toContain("Reindex now?");
		// No session id, source tag or folder of a session: /desk shows none of them.
		expect(text).not.toContain("secret-session-id");
		expect(text).not.toContain("pi:");
		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(pi.sendUserMessage).not.toHaveBeenCalled();
	});

	it("writes all open workstreams into .artifacts/ when it exists", async () => {
		mkdirSync(join(dir, ".artifacts"));
		desk.upsertWorkstream("old", { status: "done" });
		const { run } = setup();
		const [[notice]] = await run("export");
		expect(notice).toMatch(/^Exported 2 workstreams, 2 decisions to /);
		const file = written(notice);
		expect(file.startsWith(join(dir, ".artifacts", "desk-export-all-"))).toBe(true);
		const text = readFileSync(file, "utf8");
		expect(text).toContain('## Workstream "payments"');
		expect(text).toContain('## Workstream "search"');
		expect(text).not.toContain('## Workstream "old"');
		expect(text).toContain("- Asked by: ops (external)");
	});

	it("never overwrites a file: a second export gets a suffix", async () => {
		const { run } = setup();
		const first = written((await run("export payments"))[0][0]);
		writeFileSync(first, "mine");
		const second = written((await run("export payments"))[0][0]);
		const third = written((await run("export payments"))[0][0]);
		expect(second).toBe(first.replace(/\.md$/, "-2.md"));
		expect(third).toBe(first.replace(/\.md$/, "-3.md"));
		expect(readFileSync(first, "utf8")).toBe("mine");
	});

	it("keeps a fence in a decision inside its block", async () => {
		const context = "Run this:\n```sh\nrm -rf build\n```\nthen ````four````.";
		desk.addDecision({ question: "Clean?", source: "cli", context, workstream: "payments" });
		const { run } = setup();
		const text = readFileSync(written((await run("export payments"))[0][0]), "utf8");
		expect(text).toContain(`**Context**\n\n\`\`\`\`\`text\n${context}\n\`\`\`\`\`\n`);
		expect(fenced("a ``` b")).toBe("````text\na ``` b\n````");
		expect(fenced("plain\u001b[31m red")).toBe("```text\nplain [31m red\n```");
	});

	it("names a workstream the desk does not list, and writes nothing", async () => {
		const { run } = setup();
		const [[notice, level]] = await run("export nope");
		expect([notice, level]).toEqual(['desk: no workstream "nope" on the desk', "warning"]);
		expect(readdirSync(dir).filter((f) => f.startsWith("desk-export"))).toEqual([]);
	});

	it("says so when no workstream is open", async () => {
		desk.upsertWorkstream("payments", { status: "done" }, { by: "user" });
		desk.upsertWorkstream("search", { status: "done" }, { by: "user" });
		const { run } = setup();
		expect(await run("export")).toEqual([["desk: no workstream is open, so there is nothing to export", "warning"]]);
	});

	it("keeps the whole event log, past the overview's 50", async () => {
		for (let i = 1; i <= 60; i++) desk.upsertWorkstream("payments", { next: `step ${i}` });
		const { run } = setup();
		const text = readFileSync(written((await run("export payments"))[0][0]), "utf8");
		expect(text).toContain("```text\nstep 1\n```");
		expect(text).toContain("```text\nstep 60\n```");
	});

	it("says when a change cleared the blocker or the next step", async () => {
		desk.upsertWorkstream("search", { next: "wait" });
		desk.upsertWorkstream("search", { blockedOn: "", next: "" });
		const { run } = setup();
		const text = readFileSync(written((await run("export search"))[0][0]), "utf8");
		expect(text).toContain("```text\nindex rebuild\n```");
		expect(text).toContain("Blocker cleared.");
		expect(text).toContain("Next step cleared.");
	});

	it("makes a safe file name from any workstream name", () => {
		expect(slug("../../etc/passwd")).toBe("etc-passwd");
		expect(slug("front end")).toBe("front-end");
		expect(slug("決済")).toBe("決済");
		expect(slug("...")).toBe("workstream");
	});
});
