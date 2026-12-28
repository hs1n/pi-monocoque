/**
 * mono-bash-guard — Pi extension
 *
 * Registers four hooks for the main session. `before_agent_start` adds the
 * guard's rules to the system prompt, so the model plans commands inside the
 * project. `tool_call` blocks a `bash`, `edit` or `write` call that matches the
 * deny list or reaches outside the project root, before it runs. `user_bash`
 * notices when the user runs a blocked command with `!` and, once its output is
 * in the session, starts a new turn so the agent goes on. `session_start` and
 * `session_shutdown` drop that per-session state. The rules are the ones the
 * `worker` child guard uses (@hs1n/mono-guard-rules); the settings live in
 * ~/.config/mono-bash-guard/config.json and are read fresh.
 */

import { existsSync } from "node:fs";
import {
	type ExtensionAPI,
	type ExtensionContext,
	isToolCallEventType,
	type SessionEntry,
	type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { checkToolCall } from "@hs1n/mono-guard-rules";
import { configPath, configReadCandidates, isMalformedConfig } from "@hs1n/rpiv-config";
import { type BashGuardConfig, loadBashGuardConfig } from "./config.js";

const HOW_TO_TURN_OFF = `If the user wants this, they run it. To turn the guard off, set "enabled": false in ${configPath("mono-bash-guard")}.`;

/**
 * The system-prompt guideline that tells the model the rules before it acts. It names
 * the push rule the config sets, so it is built per run.
 */
export function guardGuideline(config: Pick<BashGuardConfig, "allowBranchPush" | "protectedBranches">): string {
	const branches = config.protectedBranches.map((b) => `\`${b}\``);
	const push = config.allowBranchPush
		? `\`git push\` to a protected branch (${[...branches, "the remote's default branch"].join(", ")}; a push of another branch must name the remote and the branch, as in \`git push -u origin <branch>\`, and may not force or delete), a change of where a remote points (\`git remote add\` / \`set-url\`, \`remote.*.url\`)`
		: "`git push`";
	return `Stay inside the project root: the bash guard blocks ${push}, privilege commands (\`sudo\`), \`rm\` of a path outside the project root, a write redirect or \`tee\` outside it or into \`.git/\`, a pipe into a shell, and any command or path it cannot parse. An \`edit\` or \`write\` of a path outside the project root or inside \`.git/\` is blocked as well. A redirect or \`tee\` may write the system temp folder and \`/dev/null\`; an \`edit\` or \`write\` must stay inside the project. When a call is blocked, do not retry it another way; tell the user the exact command to run with \`!\` and why. When the user runs it, you are resumed with its output.`;
}

/** The custom message type that resumes the agent after the user runs a blocked command. */
export const RESUME_MESSAGE_TYPE = "mono-bash-guard-resume";

/** How often the session is checked for the output of the user's command. */
export const RESUME_POLL_MS = 200;
/** How long a user command may run before the guard stops waiting to resume. */
export const RESUME_MAX_WAIT_MS = 30 * 60 * 1000;

/** The guard's config file when it exists but does not parse: its settings then do not apply. */
function malformedConfigPath(): string | undefined {
	const found = configReadCandidates("mono-bash-guard").find((path) => existsSync(path));
	return found !== undefined && isMalformedConfig(found) ? found : undefined;
}

function blockReason(reason: string, bash: boolean): string {
	const resume = bash ? " If the user runs this exact command with `!`, the agent resumes with its output." : "";
	// "set enabled: false" would mislead a user whose file says so but does not parse.
	const malformed = malformedConfigPath();
	const note = malformed ? ` The config file at ${malformed} is not valid JSON, so the defaults apply.` : "";
	return `The bash guard blocked this call: ${reason}. ${HOW_TO_TURN_OFF}${note}${resume}`;
}

/** The key a blocked command and a user `!` command are matched on: trimmed, whitespace collapsed. */
export function commandKey(command: string): string {
	return command.trim().replace(/\s+/g, " ");
}

function guardedInput(
	event: ToolCallEvent,
): { toolName: "bash" | "edit" | "write"; input: Record<string, unknown> } | undefined {
	if (isToolCallEventType("bash", event)) return { toolName: "bash", input: event.input };
	if (isToolCallEventType("edit", event)) {
		return { toolName: "edit", input: event.input as unknown as Record<string, unknown> };
	}
	if (isToolCallEventType("write", event)) {
		return { toolName: "write", input: event.input as unknown as Record<string, unknown> };
	}
	return undefined;
}

/** The exit code of the user's `!` command when `entry` records it, else undefined. */
function userBashResult(
	entry: SessionEntry | undefined,
	command: string,
): { exitCode: number | undefined } | undefined {
	if (entry?.type !== "message") return undefined;
	const message = entry.message;
	if (message.role !== "bashExecution" || message.command !== command) return undefined;
	return { exitCode: message.exitCode };
}

function resumeText(command: string, exitCode: number | undefined): string {
	const status = exitCode === undefined ? "did not finish" : `exited with code ${exitCode}`;
	return `The user ran the blocked command \`${command}\` and it ${status}. Its output is above. Continue the task from where it stopped.`;
}

export default function (pi: ExtensionAPI) {
	// Per-session state, held in this closure and not at module level: the commands the
	// guard blocked that the user has not run yet, and the waits for a user command's output.
	const blocked = new Set<string>();
	const waits = new Set<ReturnType<typeof setInterval>>();

	const reset = (): void => {
		blocked.clear();
		for (const timer of waits) clearInterval(timer);
		waits.clear();
	};

	/**
	 * Pi records the output of a `!` command after the `user_bash` handlers return, so
	 * the guard waits until the session leaf is that record. Any other new leaf (the user
	 * typed a message) ends the wait without a resume.
	 */
	const resumeAfter = (command: string, ctx: ExtensionContext): void => {
		const startLeaf = ctx.sessionManager.getLeafId();
		const startedAt = Date.now();
		const timer = setInterval(() => {
			const stop = (): void => {
				clearInterval(timer);
				waits.delete(timer);
			};
			if (Date.now() - startedAt > RESUME_MAX_WAIT_MS) return stop();
			if (ctx.sessionManager.getLeafId() === startLeaf) return;
			stop();
			const result = userBashResult(ctx.sessionManager.getLeafEntry(), command);
			if (!result || !ctx.isIdle()) return;
			pi.sendMessage(
				{
					customType: RESUME_MESSAGE_TYPE,
					content: resumeText(command, result.exitCode),
					display: true,
					details: { command, exitCode: result.exitCode },
				},
				{ triggerTurn: true },
			);
		}, RESUME_POLL_MS);
		timer.unref?.();
		waits.add(timer);
	};

	pi.on("session_start", async () => reset());
	pi.on("session_shutdown", async () => reset());

	pi.on("before_agent_start", async (event) => {
		const config = loadBashGuardConfig();
		if (!config.enabled) return;
		const guideline = guardGuideline(config);
		const guidelines = event.systemPromptOptions.promptGuidelines;
		if (!guidelines.includes(guideline)) guidelines.push(guideline);
	});

	pi.on("tool_call", async (event, ctx) => {
		// Only the tools the guard checks read the config: every tool call runs this.
		const guarded = guardedInput(event);
		if (!guarded) return undefined;
		const config = loadBashGuardConfig();
		if (!config.enabled) return undefined;
		const verdict = checkToolCall(guarded.toolName, guarded.input, ctx.cwd, {
			allowBranchPush: config.allowBranchPush,
			protectedBranches: config.protectedBranches,
		});
		if (verdict.ok) return undefined;
		const command = guarded.toolName === "bash" ? guarded.input.command : undefined;
		const bash = typeof command === "string";
		if (bash) blocked.add(commandKey(command));
		return { block: true, reason: blockReason(verdict.reason, bash) };
	});

	pi.on("user_bash", async (event, ctx) => {
		// `!!` keeps the output out of the model's context, so there is nothing to resume on.
		if (event.excludeFromContext) return undefined;
		const key = commandKey(event.command);
		if (!blocked.delete(key)) return undefined;
		const config = loadBashGuardConfig();
		// While the agent runs, Pi queues the output for the running turn; no resume is needed.
		if (!config.enabled || !config.autoContinue || !ctx.isIdle()) return undefined;
		resumeAfter(event.command, ctx);
		return undefined;
	});
}
