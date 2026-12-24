import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BLOCK_BEGIN } from "@hs1n/mono-desk-store";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_NAME } from "./command.js";
import { __resetDesk } from "./desk.js";
import extension from "./index.js";

let dir: string;

function setup(confirm = true) {
	const { pi, captured } = createMockPi();
	extension(pi);
	const command = captured.commands.get(COMMAND_NAME);
	if (!command) throw new Error("command not registered");
	const ctx = createMockCtx({ hasUI: true });
	vi.mocked(ctx.ui.confirm).mockResolvedValue(confirm);
	const run = (args: string) => command.handler(args, ctx as never);
	const notes = () => vi.mocked(ctx.ui.notify).mock.calls.map((c) => [c[0], c[1]]);
	return { command, ctx, run, notes, pi };
}

const conf = () => join(homedir(), ".tmux.conf");
const link = () => join(homedir(), ".local", "bin", "desk");

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "mono-desk-cmd-"));
	await __resetDesk(join(dir, "desk.db"));
	vi.stubEnv("TMUX", "");
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await __resetDesk();
	rmSync(dir, { recursive: true, force: true });
	rmSync(conf(), { force: true });
	rmSync(`${conf()}.bak`, { force: true });
	rmSync(join(homedir(), ".local", "bin"), { recursive: true, force: true });
});

describe("/desk", () => {
	it("shows the desk with cleaned text", async () => {
		const { run, notes, pi } = setup();
		const tool = vi.mocked(pi.registerTool).mock.calls[0][0];
		const ctx = createMockCtx({ sessionId: "s1" });
		await tool.execute("t", { action: "ask", question: "DB?\u001b[2J" } as never, undefined, undefined, ctx as never);
		await tool.execute(
			"t",
			{ action: "track", name: "api", next: "tests" } as never,
			undefined,
			undefined,
			ctx as never,
		);
		await run("");
		const [text] = notes()[0];
		expect(text).toContain("Desk: 1 to decide, 1 workstreams");
		expect(text).toContain("! #1 DB? [2J");
		expect(text).toContain("active  api · next: tests");
		expect(text).not.toContain("\u001b");
	});

	it("completes setup and setup remove", () => {
		const { command } = setup();
		expect(command.getArgumentCompletions?.("ro")).toEqual([expect.objectContaining({ value: "role" })]);
		expect(command.getArgumentCompletions?.("se")).toEqual([
			expect.objectContaining({ value: "setup" }),
			expect.objectContaining({ value: "setup remove" }),
		]);
		expect(command.getArgumentCompletions?.("x")).toBeNull();
	});

	it("sets up after confirmation, then says it is up to date", async () => {
		const { run, notes, ctx } = setup(true);
		await run("setup");
		const [title, message] = vi.mocked(ctx.ui.confirm).mock.calls[0];
		expect(title).toBe("Set up desk for tmux?");
		expect(message).toContain(BLOCK_BEGIN);
		expect(readFileSync(conf(), "utf8")).toContain("desk status --tmux");
		expect(existsSync(link())).toBe(true);
		expect(notes()[0][0]).toContain("tmux source-file");
		await run("setup");
		expect(vi.mocked(ctx.ui.confirm)).toHaveBeenCalledTimes(1);
		expect(notes()[1][0]).toContain("already set up");
	});

	it("changes nothing when declined", async () => {
		const { run, notes } = setup(false);
		await run("setup");
		expect(existsSync(conf())).toBe(false);
		expect(existsSync(link())).toBe(false);
		expect(notes()[0]).toEqual(["desk setup: nothing changed", "info"]);
	});

	it("removes what setup added", async () => {
		const { run } = setup(true);
		await run("setup");
		await run("setup remove");
		expect(readFileSync(conf(), "utf8")).toBe("");
		expect(existsSync(link())).toBe(false);
	});

	it("reports bad arguments and errors without throwing", async () => {
		const { run, notes } = setup();
		await run("setup now");
		expect(notes()[0]).toEqual([
			"usage: /desk, /desk role <name>, /desk wrap, /desk setup, /desk setup remove",
			"warning",
		]);
	});

	it("does nothing without a UI", async () => {
		const { command } = setup();
		const ctx = createMockCtx({ hasUI: false });
		await command.handler("setup", ctx as never);
		expect(ctx.ui.notify).not.toHaveBeenCalled();
	});
});
