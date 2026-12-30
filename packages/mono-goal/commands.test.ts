import { mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalBashOperations } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
	acceptedFor,
	type CommandExec,
	type CommandRun,
	capOutputTails,
	NOT_ACCEPTED_REASON,
	OUTPUT_TAIL_LIMIT,
	outputTail,
	runCommandCriteria,
	showCommand,
	unacceptedCommands,
} from "./commands.js";
import type { Criterion } from "./criteria.js";

const cwd = mkdtempSync(join(tmpdir(), "mono-goal-commands-"));

function command(id: string, cmd: string): Criterion {
	return { id, text: `${id} passes`, kind: "command", command: cmd };
}

function run(criteria: Criterion[], exec: CommandExec, overrides: Partial<CommandRun> = {}): Promise<unknown> {
	const accepted = Object.fromEntries(criteria.map((c) => [c.id, c.command ?? ""]));
	return runCommandCriteria({
		criteria,
		accepted,
		cwd,
		timeoutSec: 5,
		guard: {},
		exec,
		signal: new AbortController().signal,
		...overrides,
	});
}

/** A fake runner: each command writes `output` and ends with `exitCode`. */
function fakeExec(results: Record<string, { exitCode?: number; output?: string; error?: string }>) {
	return vi.fn<CommandExec>(async (cmd, _cwd, options) => {
		const result = results[cmd] ?? {};
		if (result.output) options.onData(Buffer.from(result.output));
		if (result.error) throw new Error(result.error);
		return { exitCode: result.exitCode ?? 0 };
	});
}

describe("runCommandCriteria", () => {
	it("runs each accepted command in order and reads its exit code", async () => {
		const exec = fakeExec({
			"npm test": { output: "ok\n" },
			"npm run lint": { exitCode: 2, output: "\u001b[31m3 errors\u001b[0m\n" },
		});
		const criteria = [
			command("c1", "npm test"),
			{ id: "c2", text: "docs", kind: "judgment" } as Criterion,
			command("c3", "npm run lint"),
		];
		expect(await run(criteria, exec)).toEqual({
			cancelled: false,
			verdicts: [
				{ id: "c1", verdict: "pass", reason: "exit 0", exitCode: 0, outputTail: "ok" },
				{ id: "c3", verdict: "fail", reason: "exit 2", exitCode: 2, outputTail: "3 errors" },
			],
		});
		expect(exec.mock.calls.map((call) => [call[0], call[1], call[2].timeout])).toEqual([
			["npm test", cwd, 5],
			["npm run lint", cwd, 5],
		]);
	});

	it("gives fail on a timeout, with the output so far", async () => {
		const exec = fakeExec({ "npm test": { output: "hanging test", error: "timeout:5" } });
		expect(await run([command("c1", "npm test")], exec)).toEqual({
			cancelled: false,
			verdicts: [{ id: "c1", verdict: "fail", reason: "timed out after 5s", outputTail: "hanging test" }],
		});
	});

	it("does not run a command that is not accepted or that the guard blocks", async () => {
		const exec = fakeExec({});
		const result = (await run([command("c1", "npm test"), command("c2", "sudo rm -rf /")], exec, {
			accepted: { c1: "npm  test", c2: "sudo rm -rf /" },
		})) as { verdicts: Array<Record<string, unknown>> };
		expect(exec).not.toHaveBeenCalled();
		expect(result.verdicts[0]).toEqual({
			id: "c1",
			verdict: "unknown",
			reason: NOT_ACCEPTED_REASON,
			needsUser: true,
			synthetic: true,
		});
		expect(result.verdicts[1]).toMatchObject({ id: "c2", verdict: "unknown", needsUser: true });
		expect(result.verdicts[1]?.reason).toMatch(/^blocked by guard: /);
		// Made up by mono-goal, so it never replaces a stored verdict.
		expect(result.verdicts[1]?.synthetic).toBe(true);
	});

	it("runs Pi's command prefix before the command, and tells when each command starts", async () => {
		const exec = fakeExec({ "shopt -s expand_aliases\nnpm test": { exitCode: 0 } });
		const started: string[] = [];
		const result = (await run([command("c1", "npm test"), command("c2", "sudo rm -rf /")], exec, {
			commandPrefix: "shopt -s expand_aliases",
			onStart: (criterion) => started.push(criterion.id),
		})) as { verdicts: Array<Record<string, unknown>> };
		expect(exec.mock.calls.map((call) => call[0])).toEqual(["shopt -s expand_aliases\nnpm test"]);
		expect(result.verdicts[0]).toMatchObject({ verdict: "pass" });
		// The guard checks the command itself; a blocked command never starts.
		expect(result.verdicts[1]?.reason).toMatch(/^blocked by guard: /);
		expect(started).toEqual(["c1"]);
	});

	it("applies the push rules it is given", async () => {
		const exec = fakeExec({});
		const push = [command("c1", "git push origin feature")];
		const blocked = (await run(push, exec)) as { verdicts: Array<{ reason: string }> };
		expect(blocked.verdicts[0]?.reason).toMatch(/^blocked by guard: /);
		await run(push, exec, { guard: { allowBranchPush: true } });
		expect(exec).toHaveBeenCalledTimes(1);
	});

	it("gives unknown that needs the user when a command cannot start", async () => {
		const exec = fakeExec({ "npm test": { error: "Working directory does not exist" } });
		const result = (await run([command("c1", "npm test")], exec)) as { verdicts: Array<Record<string, unknown>> };
		expect(result.verdicts[0]).toMatchObject({ verdict: "unknown", needsUser: true, synthetic: true });
	});

	it("stops with no verdict when the signal aborts", async () => {
		const controller = new AbortController();
		const exec = vi.fn<CommandExec>(async (cmd) => {
			if (cmd === "first") controller.abort();
			throw new Error("aborted");
		});
		const result = await run([command("c1", "first"), command("c2", "second")], exec, { signal: controller.signal });
		expect(result).toEqual({ cancelled: true });
		expect(exec).toHaveBeenCalledTimes(1);
	});

	it("runs a real shell command and reads its exit code", async () => {
		const { exec } = createLocalBashOperations();
		const result = await run([command("c1", "true"), command("c2", "echo out; false")], exec);
		expect(result).toMatchObject({
			cancelled: false,
			verdicts: [
				{ id: "c1", verdict: "pass", exitCode: 0 },
				{ id: "c2", verdict: "fail", reason: "exit 1", outputTail: "out" },
			],
		});
	});
});

describe("command helpers", () => {
	it("finds the commands whose exact text is not accepted", () => {
		const criteria = [command("c1", "npm test"), command("c2", "npm run lint")];
		expect(unacceptedCommands(criteria, { c1: "npm test", c2: "npm run  lint" }).map((c) => c.id)).toEqual(["c2"]);
		expect(unacceptedCommands(criteria, {}).map((c) => c.id)).toEqual(["c1", "c2"]);
	});

	it("shows control characters of a command as escapes", () => {
		expect(showCommand("echo a\nrm -rf x\u001b[2K")).toBe("echo a\\u000arm -rf x\\u001b[2K");
	});

	it("shows bidi, zero-width and unusual space characters as escapes", () => {
		expect(showCommand("echo safe\u202e;fr- mr\u202c")).toBe("echo safe\\u{202e};fr- mr\\u{202c}");
		expect(showCommand("ls\u2066 x\u2069")).toBe("ls\\u{2066} x\\u{2069}");
		expect(showCommand("rm\u200b -rf\ufeff")).toBe("rm\\u{200b} -rf\\u{feff}");
		expect(showCommand("a\u00a0b\u2003c\u3000d\u2028e\tf")).toBe("a\\u{a0}b\\u{2003}c\\u{3000}d\\u{2028}e\\u0009f");
		// An astral format character, and plain text that stays as it is.
		expect(showCommand("x\u{e0001}y")).toBe("x\\u{e0001}y");
		expect(showCommand("npm test -- --grep 'é ✓'")).toBe("npm test -- --grep 'é ✓'");
	});

	it("applies accepted commands only in the folder they were accepted for", () => {
		const real = realpathSync(cwd);
		const link = join(mkdtempSync(join(tmpdir(), "mono-goal-link-")), "here");
		symlinkSync(cwd, link);
		const accepted = { cwd: real, commands: { c1: "npm test" } };
		expect(acceptedFor(accepted, cwd)).toEqual({ c1: "npm test" });
		expect(acceptedFor(accepted, link)).toEqual({ c1: "npm test" });
		expect(acceptedFor(accepted, tmpdir())).toEqual({});
		expect(acceptedFor(undefined, cwd)).toEqual({});
	});

	it("keeps the tail of a long output within the limit", () => {
		const output = Array.from({ length: 2_000 }, (_, i) => `line ${i}`).join("\n");
		const tail = outputTail(output);
		expect(tail.length).toBeLessThanOrEqual(OUTPUT_TAIL_LIMIT);
		expect(tail.endsWith("line 1999")).toBe(true);
	});

	it("caps the output tails of all verdicts together", () => {
		const long = "x".repeat(OUTPUT_TAIL_LIMIT);
		const capped = capOutputTails(
			[1, 2, 3].map((n) => ({ id: `c${n}`, verdict: "fail" as const, reason: "exit 1", outputTail: long })),
			6_000,
		);
		expect(capped.map((v) => v.outputTail?.length ?? 0)).toEqual([4_000, 2_000, 0]);
		expect("outputTail" in (capped[2] ?? {})).toBe(false);
	});
});
