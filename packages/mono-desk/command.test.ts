import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "mono-desk-cmd-"));
	await __resetDesk(join(dir, "desk.db"));
	vi.stubEnv("TMUX", "");
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await __resetDesk();
	rmSync(dir, { recursive: true, force: true });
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

	it("completes role and wrap", () => {
		const { command } = setup();
		expect(command.getArgumentCompletions?.("ro")).toEqual([expect.objectContaining({ value: "role" })]);
		expect(command.getArgumentCompletions?.("wr")).toEqual([expect.objectContaining({ value: "wrap" })]);
		expect(command.getArgumentCompletions?.("se")).toBeNull();
		expect(command.getArgumentCompletions?.("x")).toBeNull();
	});

	it("reports bad arguments and errors without throwing", async () => {
		const { run, notes } = setup();
		await run("setup");
		expect(notes()[0]).toEqual(["usage: /desk, /desk role <name>, /desk wrap", "warning"]);
	});

	it("does nothing without a UI", async () => {
		const { command } = setup();
		const ctx = createMockCtx({ hasUI: false });
		await command.handler("", ctx as never);
		expect(ctx.ui.notify).not.toHaveBeenCalled();
	});
});
