/**
 * commands — the goal check for command criteria. Each accepted command runs
 * in the project directory through the host's local shell runner, one at a
 * time and in criterion order. Exit code 0 is a pass. No model is used.
 *
 * A command runs only when the user accepted its exact text, and only when the
 * bash guard rules of `@hs1n/mono-guard-rules` allow it. A timeout is a `fail`.
 * An abort stops the whole run and gives no verdict.
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { type BashOperations, truncateTail } from "@earendil-works/pi-coding-agent";
import type { AcceptedCommands } from "@hs1n/mono-desk-store";
import { checkToolCall, type GuardOptions } from "@hs1n/mono-guard-rules";
import type { Criterion } from "./criteria.js";
import type { CriterionVerdict } from "./judge.js";

/** The host runner of one shell command: `createLocalBashOperations().exec`. */
export type CommandExec = BashOperations["exec"];

/** The most characters of output one command verdict keeps. The tail is kept. */
export const OUTPUT_TAIL_LIMIT = 4_000;
/** The most characters of command output in one continuation, over all failed commands. */
export const CONTINUATION_OUTPUT_LIMIT = 8_000;
/** The output held in memory while a command runs, before the tail is cut. */
const BUFFER_LIMIT = 64_000;

export const NOT_ACCEPTED_REASON = "the user has not accepted this command";

/** A command criterion with its command. */
export type CommandCriterion = Criterion & { kind: "command"; command: string };

export function commandCriteria(criteria: readonly Criterion[]): CommandCriterion[] {
	return criteria.filter(
		(criterion): criterion is CommandCriterion =>
			criterion.kind === "command" && typeof criterion.command === "string",
	);
}

/** The command criteria whose exact command text the user has not accepted. */
export function unacceptedCommands(
	criteria: readonly Criterion[],
	accepted: Readonly<Record<string, string>>,
): CommandCriterion[] {
	return commandCriteria(criteria).filter((criterion) => accepted[criterion.id] !== criterion.command);
}

/** The real path of a folder, or the resolved path when it cannot be read. */
export function realFolder(cwd: string): string {
	try {
		return realpathSync(cwd);
	} catch {
		return resolve(cwd);
	}
}

/**
 * The accepted commands that apply in `cwd`: none when they were accepted for
 * another folder. The folders are compared as real paths.
 */
export function acceptedFor(accepted: AcceptedCommands | undefined, cwd: string): Record<string, string> {
	if (!accepted || accepted.cwd !== realFolder(cwd)) return {};
	return { ...accepted.commands };
}

/**
 * Text for the acceptance dialog, shown as it runs: control characters
 * (`Cc`), format characters (`Cf`: bidi and zero-width marks), line and
 * paragraph separators and every whitespace other than a plain space are
 * shown as escapes. A C0 or C1 character keeps the `\u000a` form; any other is `\u{200b}`.
 */
export function showCommand(command: string): string {
	return command.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[^\S ]/gu, (char) => {
		const code = char.codePointAt(0) ?? 0;
		if (code <= 0x9f) return `\\u${code.toString(16).padStart(4, "0")}`;
		return `\\u{${code.toString(16)}}`;
	});
}

/** Output as plain text: no terminal escape codes and no control characters but newline and tab. */
function plainOutput(text: string): string {
	return text
		.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
		.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\r\n?/g, "\n")
		.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

/** The last `limit` characters of the output, cut at a line where it can be. */
export function outputTail(output: string, limit = OUTPUT_TAIL_LIMIT): string {
	const plain = plainOutput(output).replace(/\s+$/, "");
	if (plain.length <= limit) return plain;
	// A byte limit also caps the characters, since a character is at least one byte.
	return truncateTail(plain, { maxBytes: limit, maxLines: Number.MAX_SAFE_INTEGER }).content;
}

export interface CommandRun {
	criteria: readonly Criterion[];
	/** Criterion id to the exact command text the user accepted. */
	accepted: Readonly<Record<string, string>>;
	cwd: string;
	timeoutSec: number;
	guard: GuardOptions;
	exec: CommandExec;
	signal: AbortSignal;
	/** Pi's `shellCommandPrefix`: run on its own line before each command. The guard checks only the command. */
	commandPrefix?: string;
	/** Called just before a command starts, after its acceptance and guard checks. */
	onStart?: (criterion: CommandCriterion) => void;
}

export type CommandRunResult = { cancelled: true } | { cancelled: false; verdicts: CriterionVerdict[] };

const CANCELLED: CommandRunResult = { cancelled: true };

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Run each command criterion in order and give one verdict per criterion.
 * A command that is not accepted, that the guard blocks or that cannot start is
 * `unknown` with `needsUser`: the agent cannot change it. `{ cancelled: true }`
 * when `signal` aborts.
 */
export async function runCommandCriteria(run: CommandRun): Promise<CommandRunResult> {
	const verdicts: CriterionVerdict[] = [];
	for (const criterion of commandCriteria(run.criteria)) {
		if (run.signal.aborted) return CANCELLED;
		const { id, command } = criterion;
		if (run.accepted[id] !== command) {
			verdicts.push({ id, verdict: "unknown", reason: NOT_ACCEPTED_REASON, needsUser: true, synthetic: true });
			continue;
		}
		const guard = checkToolCall("bash", { command }, run.cwd, run.guard);
		if (!guard.ok) {
			// Made up by mono-goal, not a result of the command: a stored pass stays.
			verdicts.push({
				id,
				verdict: "unknown",
				reason: `blocked by guard: ${guard.reason}`,
				needsUser: true,
				synthetic: true,
			});
			continue;
		}
		let output = "";
		const decoder = new TextDecoder();
		const onData = (data: Buffer) => {
			output += decoder.decode(data, { stream: true });
			if (output.length > BUFFER_LIMIT * 2) output = output.slice(-BUFFER_LIMIT);
		};
		let exitCode: number | null;
		const shellCommand = run.commandPrefix ? `${run.commandPrefix}\n${command}` : command;
		try {
			run.onStart?.(criterion);
			({ exitCode } = await run.exec(shellCommand, run.cwd, {
				onData,
				signal: run.signal,
				timeout: run.timeoutSec,
			}));
		} catch (error) {
			if (run.signal.aborted) return CANCELLED;
			output += decoder.decode();
			const message = errorText(error);
			if (message.startsWith("timeout:")) {
				verdicts.push({
					id,
					verdict: "fail",
					reason: `timed out after ${run.timeoutSec}s`,
					outputTail: outputTail(output),
				});
			} else {
				verdicts.push({
					id,
					verdict: "unknown",
					reason: `the command could not run: ${message}`,
					needsUser: true,
					synthetic: true,
				});
			}
			continue;
		}
		if (run.signal.aborted) return CANCELLED;
		output += decoder.decode();
		// The host reports a signal kill as 128 + the signal number; null is a failed command.
		const code = exitCode ?? 1;
		verdicts.push({
			id,
			verdict: code === 0 ? "pass" : "fail",
			reason: `exit ${code}`,
			exitCode: code,
			outputTail: outputTail(output),
		});
	}
	return { cancelled: false, verdicts };
}

/** The verdicts with their output tails cut to `limit` characters in all, in criterion order. */
export function capOutputTails(
	verdicts: readonly CriterionVerdict[],
	limit = CONTINUATION_OUTPUT_LIMIT,
): CriterionVerdict[] {
	let left = limit;
	return verdicts.map((verdict) => {
		if (verdict.outputTail === undefined) return verdict;
		const tail = left > 0 ? outputTail(verdict.outputTail, left) : "";
		left -= tail.length;
		const { outputTail: _dropped, ...rest } = verdict;
		return tail ? { ...rest, outputTail: tail } : rest;
	});
}
